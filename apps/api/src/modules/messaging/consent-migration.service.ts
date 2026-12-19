import { ForbiddenException, Inject, Injectable } from '@nestjs/common';
import { sql, type Kysely } from 'kysely';
import {
  DEFAULT_MIGRATION_PURPOSES, MIGRATION_HOUSEHOLD_STATUSES,
  type ConsentMigrationDryRunInput, type ConsentMigrationRunInput, type MigrationCategory, type ResolveConsentExceptionInput,
} from '@bms/shared';
import type { DB } from '../../platform/db';
import { type SecretSource } from '../../platform/origin.guard';
import { withTx, type RequestCtx } from '../../platform/tx';
import { PermissionsService } from '../identity/permissions.service';
import { NotifyService } from '../notify/notify.service';
import { MessagingError } from './messaging.errors';
import { maskPhone } from './mask-phone';

/** The SSM flag that lets the run endpoint work in production. Created by a person after reviewing a dry run, never by code. */
export const CONSENT_MIGRATION_FLAG = '/bms/consent-migration-authorized';

/** Where the run endpoint asks whether it is in production, and whether the flag is set. Tests pass a fake. */
export interface ConsentMigrationEnv {
  isProduction(): boolean;
  authorized(): Promise<boolean>;
}
export const CONSENT_MIGRATION_ENV = Symbol('BMS_CONSENT_MIGRATION_ENV');

/** Production is NODE_ENV=production; the flag is read like the origin secret (SSM through SecretSource). A missing or unreadable parameter means "not authorized". */
export const consentMigrationEnvFrom = (secrets: SecretSource, env: NodeJS.ProcessEnv = process.env): ConsentMigrationEnv => ({
  isProduction: () => env.NODE_ENV === 'production',
  authorized: async () => {
    try {
      return (await secrets.get(CONSENT_MIGRATION_FLAG))[0]?.trim() === 'true';
    } catch {
      return false;
    }
  },
});

interface PlanRow {
  person_id: string;
  household_id: string;
  ref_code: string | null;
  phone_number_id: string | null;
  e164: string | null;
  category: MigrationCategory;
  wa: string[] | null;
  sms: string[] | null;
  blocked: number;
}

export interface DryRunSummary {
  totalBeneficiaries: number;
  eligible: number;
  validPhone: number;
  alreadyConsented: number;
  optedOut: number;
  missingPhone: number;
  invalidPhone: number;
  notEligible: number;
  sharedWithinHousehold: number;
  sharedAcrossHouseholds: number;
  sharedAcrossNumbers: number;
  relativeNumber: number;
  ambiguous: number;
  exceptionResolved: number;
  toGrant: number;
  partlyOptedOutTuples: number;
}

export interface DryRunView {
  dryRunId: string;
  countryId: string;
  cutoff: string;
  scope: { purposes: string[]; channels: string[]; statuses: string[] };
  evidence: { description: string; reference: string | null; date: string };
  hash: string;
  summary: DryRunSummary;
  /** Masked samples, a few per category: reference code, person id, masked number. */
  csv: string;
}

export interface BatchView {
  id: string;
  countryId: string;
  label: string;
  cutoff: string;
  status: 'dry_run' | 'queued' | 'applied' | 'superseded';
  undone: boolean;
  scope: Record<string, unknown>;
  evidence: Record<string, unknown>;
  summary: Record<string, unknown> | null;
  events: { granted: number; withdrawn: number };
  createdAt: string;
  appliedAt: string | null;
}

export interface ExceptionView {
  id: string;
  countryId: string;
  kind: string;
  status: 'open' | 'resolved';
  batchId: string | null;
  personId: string | null;
  maskedPhone: string | null;
  householdIds: string[];
  /** For a number shared across households: each person on it (reference code and name), the people the staff decide for. */
  persons: Array<{ personId: string; householdId: string | null; refCode: string | null; name: string | null }>;
  detail: Record<string, unknown>;
  resolution: Record<string, unknown> | null;
  createdAt: string;
  resolvedAt: string | null;
}

const SAMPLES_PER_CATEGORY = 5;
const csvCell = (v: string | null): string => (v === null ? '' : /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
const csvLine = (cells: Array<string | null>): string => cells.map(csvCell).join(',');
const today = (): string => new Date().toISOString().slice(0, 10);

/**
 * The legacy consent migration (design 7, 12.5). A dry run is a `consent_migration_batches` row that writes no consent and no exception; the run
 * is authorized for that one dry run by id and hash, and executed by the worker (app.consent_migration_apply). Events are never deleted: an undo
 * appends `withdrawn` events with source `legacy_undo`.
 */
@Injectable()
export class ConsentMigrationService {
  constructor(
    @Inject(CONSENT_MIGRATION_ENV) private readonly env: ConsentMigrationEnv,
    @Inject(NotifyService) private readonly notify: NotifyService,
  ) {}

  // ---- dry run

  async dryRun(ctx: RequestCtx, input: ConsentMigrationDryRunInput, headerCountry?: string): Promise<DryRunView> {
    const countryId = (input.countryId ?? headerCountry ?? (ctx.countryIds.length === 1 ? ctx.countryIds[0] : undefined))?.toLowerCase();
    if (!countryId) throw new MessagingError('migration_country_required', 'Choose the country this migration is for');
    if (input.cutoff > today()) throw new MessagingError('cutoff_in_future', 'The cutoff date cannot be later than today');
    const evidenceDate = input.evidence?.date ?? input.cutoff;
    if (evidenceDate > input.cutoff) throw new MessagingError('evidence_after_cutoff', 'The evidence date cannot be later than the cutoff');
    const scope = { purposes: input.purposes ?? [...DEFAULT_MIGRATION_PURPOSES], channels: ['whatsapp', 'sms'], statuses: [...MIGRATION_HOUSEHOLD_STATUSES] };
    const evidence = {
      description: input.evidence?.description ?? `Consent given before ${input.cutoff} by existing beneficiaries (institutional record)`,
      reference: input.evidence?.reference ?? null,
      date: evidenceDate,
    };
    return withTx(ctx, async (tx) => {
      await this.requireAllowed(tx, ctx, countryId);
      const known = await sql`select 1 from countries where id = ${countryId}::uuid`.execute(tx);
      if (known.rows.length === 0) throw new MessagingError('batch_not_found', 'Country not found');
      const b = await sql<{ id: string }>`
        insert into consent_migration_batches (country_id, label, cutoff_at, scope, evidence, status)
        values (${countryId}::uuid, ${`Legacy consent, cutoff ${input.cutoff}`}, (${input.cutoff}::date + 1)::timestamp at time zone 'UTC',
                ${JSON.stringify(scope)}::jsonb, ${JSON.stringify(evidence)}::jsonb, 'dry_run')
        returning id`.execute(tx);
      const id = b.rows[0]!.id;
      // an earlier dry run that was never authorized is replaced by this one
      await sql`update consent_migration_batches set status = 'superseded' where country_id = ${countryId}::uuid and status = 'dry_run' and run_requested_at is null and id <> ${id}::uuid`.execute(tx);
      const rows = await this.plan(tx, id);
      const summary = summarize(rows);
      const hash = (await sql<{ h: string }>`select app.consent_migration_hash(${id}::uuid) as h`.execute(tx)).rows[0]!.h;
      await sql`update consent_migration_batches set dry_run_hash = ${hash}, summary = ${JSON.stringify({ dryRun: summary })}::jsonb where id = ${id}::uuid`.execute(tx);
      await sql`select app.audit_business('consent_migration_dry_run', null, ${JSON.stringify({ batchId: id, countryId, cutoff: input.cutoff, toGrant: summary.toGrant })}::jsonb)`.execute(tx);
      return { dryRunId: id, countryId, cutoff: input.cutoff, scope, evidence, hash, summary, csv: samplesCsv(rows) };
    });
  }

  /** The full masked list of one dry-run category, as CSV text. */
  async list(ctx: RequestCtx, id: string, category: MigrationCategory): Promise<{ csv: string; count: number }> {
    return withTx(ctx, async (tx) => {
      const b = await this.batch(tx, ctx, id);
      const rows = (await this.plan(tx, b.id)).filter((r) => r.category === category);
      return { csv: [csvLine(['category', 'reference', 'person', 'number']), ...rows.map(lineOf)].join('\n') + '\n', count: rows.length };
    });
  }

  // ---- run

  /** Authorizes one specific dry run (id and hash) and queues the worker. A repeat changes nothing. */
  async run(ctx: RequestCtx, input: ConsentMigrationRunInput): Promise<BatchView> {
    // Production needs the separate SSM authorization, whoever asks.
    if (this.env.isProduction() && !(await this.env.authorized())) {
      throw new MessagingError('production_not_authorized', 'The legacy consent migration is not authorized in production');
    }
    return withTx(ctx, async (tx) => {
      const b = await this.batch(tx, ctx, input.dryRunId, true);
      if (b.run_requested_at) return this.view(tx, b.id); // already authorized: the same answer, no second job
      if (b.status !== 'dry_run') throw new MessagingError('dry_run_not_runnable', 'This dry run can no longer be run', { status: b.status });
      const hash = (await sql<{ h: string }>`select app.consent_migration_hash(${b.id}::uuid) as h`.execute(tx)).rows[0]!.h;
      if (hash !== b.dry_run_hash) throw new MessagingError('dry_run_stale', 'The data changed since this dry run');
      const dry = (b.summary as { dryRun?: DryRunSummary } | null)?.dryRun;
      const toGrant = Number(dry?.toGrant ?? 0);
      // a run that only opens follow-up items (numbers shared across households, relatives') is still a run; one that does neither is not
      if (toGrant + Number(dry?.sharedAcrossHouseholds ?? 0) + Number(dry?.relativeNumber ?? 0) + Number(dry?.ambiguous ?? 0) === 0) throw new MessagingError('nothing_to_run', 'Nothing to grant and nothing to review');
      const expected = `RUN ${toGrant}`;
      if (input.confirm.replace(/\s+/g, ' ').toUpperCase() !== expected) throw new MessagingError('confirm_mismatch', `Type ${expected} to confirm`, { expected });
      await sql`update consent_migration_batches set run_requested_at = now(), run_requested_by = ${ctx.userId}::uuid, run_reason = ${input.reason ?? null} where id = ${b.id}::uuid`.execute(tx);
      await this.notify.queueConsentMigration(tx, { batchId: b.id });
      await sql`select app.audit_business('consent_migration_run', ${input.reason ?? null}, ${JSON.stringify({ batchId: b.id, countryId: b.country_id, toGrant })}::jsonb)`.execute(tx);
      return this.view(tx, b.id);
    });
  }

  async batches(ctx: RequestCtx): Promise<BatchView[]> {
    return withTx(ctx, async (tx) => {
      await this.requireAny(tx, ctx);
      const r = await sql<{ id: string }>`select id from consent_migration_batches order by created_at desc, id limit 200`.execute(tx);
      return Promise.all(r.rows.map((x) => this.view(tx, x.id)));
    });
  }

  // ---- undo

  /**
   * Withdraws what this batch granted, tuple by tuple, as new `withdrawn` events with source `legacy_undo`; nothing is deleted. A tuple someone
   * changed since (withdrew, or granted again by another source) is left alone, so a second undo adds nothing.
   */
  async undo(ctx: RequestCtx, id: string, reason: string): Promise<{ withdrawn: number; batch: BatchView }> {
    return withTx(ctx, async (tx) => {
      const b = await this.batch(tx, ctx, id, true, 'batch_not_found');
      if (b.status !== 'applied') throw new MessagingError('batch_not_applied', 'This batch has not been applied', { status: b.status });
      const r = await sql`
        with live as (
          -- the tuples whose newest event is still a grant of this batch
          select e.person_id, e.phone_number_id, e.country_id, e.id as event_id, v.channel, v.purpose
          from messaging_consents e
          join current_messaging_consent v on v.event_id = e.id and v.status = 'granted'
          where e.batch_id = ${b.id}::uuid and e.source = 'legacy_consent' and e.status = 'granted'
        ),
        grouped as (
          select person_id, phone_number_id, country_id, event_id, channel, array_agg(purpose order by purpose) as purposes
          from live group by person_id, phone_number_id, country_id, event_id, channel
        )
        insert into messaging_consents (country_id, person_id, phone_number_id, status, purposes, channels, source, recorded_by, evidence, batch_id, stop_event_id)
        select country_id, person_id, phone_number_id, 'withdrawn', purposes, array[channel], 'legacy_undo', ${ctx.userId}::uuid,
               ${JSON.stringify({ reason, undoOfBatch: b.id })}::jsonb, ${b.id}::uuid, event_id
        from grouped`.execute(tx);
      const withdrawn = Number(r.numAffectedRows ?? 0);
      await sql`
        update consent_migration_batches
        set summary = coalesce(summary, '{}'::jsonb) || jsonb_build_object('undo', coalesce(summary -> 'undo', '{}'::jsonb)
              || jsonb_build_object('at', now(), 'by', ${ctx.userId}::text, 'reason', ${reason}::text, 'events', coalesce((summary #>> '{undo,events}')::int, 0) + ${withdrawn}::int))
        where id = ${b.id}::uuid`.execute(tx);
      await sql`select app.audit_business('consent_migration_undo', ${reason}, ${JSON.stringify({ batchId: b.id, withdrawn })}::jsonb)`.execute(tx);
      return { withdrawn, batch: await this.view(tx, b.id) };
    });
  }

  // ---- exceptions (design 12.5)

  async exceptions(ctx: RequestCtx, countryId: string, f: { status?: 'open' | 'resolved'; kind?: string }): Promise<ExceptionView[]> {
    return withTx(ctx, async (tx) => {
      const r = await sql<Row>`
        select e.id, e.country_id, e.kind, e.status, e.batch_id, e.person_id, ph.e164, e.household_ids, e.detail, e.resolution, e.created_at, e.resolved_at
        from consent_exceptions e left join phone_numbers ph on ph.id = e.phone_number_id
        where e.country_id = ${countryId}::uuid ${f.status ? sql`and e.status = ${f.status}` : sql``} ${f.kind ? sql`and e.kind = ${f.kind}` : sql``}
        order by (e.status = 'open') desc, e.created_at desc, e.id limit 500`.execute(tx);
      return Promise.all(r.rows.map((x) => this.exceptionView(tx, x)));
    });
  }

  /**
   * Resolves one exception: records the arrangement, and grants or declines per person within the batch's evidence scope (the plan's rules:
   * never over a withdrawal, never an already granted tuple). A decline writes nothing; nobody is re-registered.
   */
  async resolve(ctx: RequestCtx, countryId: string, input: ResolveConsentExceptionInput): Promise<ExceptionView> {
    return withTx(ctx, async (tx) => {
      const found = await sql<Row & { phone_number_id: string | null }>`
        select e.id, e.country_id, e.kind, e.status, e.batch_id, e.person_id, e.phone_number_id, ph.e164, e.household_ids, e.detail, e.resolution, e.created_at, e.resolved_at
        from consent_exceptions e left join phone_numbers ph on ph.id = e.phone_number_id
        where e.id = ${input.exceptionId}::uuid and e.country_id = ${countryId}::uuid for update of e`.execute(tx);
      const e = found.rows[0];
      if (!e) throw new MessagingError('exception_not_found', 'Consent follow-up item not found');
      if (e.status === 'resolved') throw new MessagingError('exception_already_resolved', 'Already resolved');

      const listed = e.person_id ? [e.person_id] : ((e.detail as { persons?: Array<{ personId: string }> }).persons ?? []).map((p) => p.personId);
      const grantable = e.batch_id !== null && ['shared_across_households', 'relative_number', 'ambiguous'].includes(e.kind);
      const ids = input.decisions.map((d) => d.personId);
      if (!grantable) {
        if (ids.length > 0) throw new MessagingError('exception_decisions_invalid', 'No decisions apply', { reason: 'this kind of follow-up item takes no grant or decline' });
      } else {
        const bad = ids.find((p) => !listed.includes(p));
        if (bad || new Set(ids).size !== ids.length) throw new MessagingError('exception_decisions_invalid', 'Decisions do not fit', { reason: 'a person is not on this item, or is listed twice' });
        if (listed.some((p) => !ids.includes(p))) throw new MessagingError('exception_decisions_invalid', 'Decisions do not fit', { reason: 'every person on the item needs a decision' });
      }

      let granted = 0;
      if (grantable) {
        const b = (await sql<{ scope: { purposes?: string[]; channels?: string[] }; evidence: { date?: string }; cutoff_at: Date }>`
          select scope, evidence, cutoff_at from consent_migration_batches where id = ${e.batch_id}::uuid`.execute(tx)).rows[0]!;
        const purposes = b.scope.purposes?.length ? b.scope.purposes : [...DEFAULT_MIGRATION_PURPOSES];
        const channels = b.scope.channels?.length ? b.scope.channels : ['whatsapp', 'sms'];
        const on = b.evidence.date ?? b.cutoff_at.toISOString().slice(0, 10);
        for (const d of input.decisions.filter((x) => x.grant)) {
          granted += await this.grantWithinScope(tx, ctx, e, d.personId, purposes, channels, on, input);
        }
      }
      await sql`
        update consent_exceptions set status = 'resolved', resolved_by = ${ctx.userId}::uuid, resolved_at = now(),
          resolution = ${JSON.stringify({ arrangement: input.arrangement, note: input.note ?? null, decisions: input.decisions, granted })}::jsonb
        where id = ${e.id}::uuid`.execute(tx);
      await sql`select app.audit_business('consent_exception_resolved', ${input.note ?? null}, ${JSON.stringify({ exceptionId: e.id, kind: e.kind, arrangement: input.arrangement, granted })}::jsonb)`.execute(tx);
      const after = await sql<Row>`
        select e.id, e.country_id, e.kind, e.status, e.batch_id, e.person_id, ph.e164, e.household_ids, e.detail, e.resolution, e.created_at, e.resolved_at
        from consent_exceptions e left join phone_numbers ph on ph.id = e.phone_number_id where e.id = ${e.id}::uuid`.execute(tx);
      return this.exceptionView(tx, after.rows[0]!);
    });
  }

  // ---- internals

  /** Grants the batch's scope for one person on the exception's number, skipping tuples already granted, ever withdrawn or stopped. Returns the events written. */
  private async grantWithinScope(
    tx: Kysely<DB>, ctx: RequestCtx, e: { id: string; batch_id: string | null; phone_number_id: string | null; country_id: string },
    personId: string, purposes: string[], channels: string[], consentedOn: string, input: ResolveConsentExceptionInput,
  ): Promise<number> {
    if (!e.phone_number_id) return 0;
    // the person must really hold this number (a contact that existed at the cutoff is the only one a batch covers)
    const own = await sql`
      select 1 from person_contacts c join consent_migration_batches b on b.id = ${e.batch_id}::uuid
      where c.person_id = ${personId}::uuid and c.phone_number_id = ${e.phone_number_id}::uuid and c.created_at < b.cutoff_at limit 1`.execute(tx);
    if (own.rows.length === 0) throw new MessagingError('exception_decisions_invalid', 'Decisions do not fit', { reason: 'a person does not hold this number at the cutoff' });
    const rows = await sql<{ channel: string; purpose: string }>`
      select g.ch as channel, g.pu as purpose
      from (select ch, pu from unnest(${channels}::text[]) ch, unnest(${purposes}::text[]) pu) g
      where not exists (select 1 from current_messaging_consent v where v.person_id = ${personId}::uuid and v.contact_key = ${`p:${e.phone_number_id}`} and v.channel = g.ch and v.purpose = g.pu and v.status = 'granted')
        and not exists (select 1 from messaging_consents c, unnest(c.channels) ch, unnest(c.purposes) pu
                        where c.person_id = ${personId}::uuid and c.phone_number_id = ${e.phone_number_id}::uuid and c.status = 'withdrawn' and ch = g.ch and pu = g.pu)
        and not app.messaging_number_stopped(${e.phone_number_id}::uuid, g.ch)`.execute(tx);
    const byChannel = new Map<string, string[]>();
    for (const r of rows.rows) byChannel.set(r.channel, [...(byChannel.get(r.channel) ?? []), r.purpose]);
    // channels with the same purposes share one event
    const groups = new Map<string, { channels: string[]; purposes: string[] }>();
    for (const [ch, pu] of byChannel) {
      const key = [...pu].sort().join(',');
      const g = groups.get(key) ?? { channels: [], purposes: [...pu].sort() };
      g.channels.push(ch);
      groups.set(key, g);
    }
    let n = 0;
    for (const g of groups.values()) {
      await sql`
        insert into messaging_consents (country_id, person_id, phone_number_id, status, purposes, channels, source, recorded_by, consented_on, evidence, batch_id)
        values (${e.country_id}::uuid, ${personId}::uuid, ${e.phone_number_id}::uuid, 'granted', ${g.purposes}::text[], ${g.channels}::text[], 'legacy_consent', ${ctx.userId}::uuid,
                ${consentedOn}::date, ${JSON.stringify({ exceptionId: e.id, arrangement: input.arrangement })}::jsonb, ${e.batch_id}::uuid)`.execute(tx);
      n += 1;
    }
    return n;
  }

  private plan(tx: Kysely<DB>, batchId: string): Promise<PlanRow[]> {
    return sql<PlanRow>`
      select out_person as person_id, out_household as household_id, out_ref as ref_code, out_phone as phone_number_id, out_e164 as e164,
             out_category as category, out_wa as wa, out_sms as sms, out_blocked as blocked
      from app.consent_migration_plan(${batchId}::uuid) order by out_category, out_ref, out_person, out_phone`.execute(tx).then((r) => r.rows);
  }

  private async batch(tx: Kysely<DB>, ctx: RequestCtx, id: string, forUpdate = false, notFound: 'dry_run_not_found' | 'batch_not_found' = 'dry_run_not_found'): Promise<BatchRow> {
    const r = await sql<BatchRow>`
      select id, country_id, status, run_requested_at, dry_run_hash, summary from consent_migration_batches where id = ${id}::uuid ${forUpdate ? sql`for update` : sql``}`.execute(tx);
    const b = r.rows[0];
    if (!b) throw new MessagingError(notFound, 'Batch not found');
    await this.requireAllowed(tx, ctx, b.country_id);
    return b;
  }

  /** `consent_migration` is System Admin only; the database lets any API session write these tables, so the service checks it for the batch's country. */
  private async requireAllowed(tx: Kysely<DB>, ctx: RequestCtx, countryId: string): Promise<void> {
    const held = await new PermissionsService(tx).countriesWith(ctx.userId, 'consent_migration');
    if (!held.includes(countryId) || !ctx.countryIds.includes(countryId)) this.denied();
  }

  private async requireAny(tx: Kysely<DB>, ctx: RequestCtx): Promise<void> {
    const held = await new PermissionsService(tx).countriesWith(ctx.userId, 'consent_migration');
    if (!held.some((c) => ctx.countryIds.includes(c))) this.denied();
  }

  private denied(): never {
    throw new ForbiddenException({
      error: 'permission_denied',
      message: 'You do not have the consent_migration permission in this country. Ask a System Admin to grant it.',
      missingPermission: 'consent_migration',
    });
  }

  private async view(tx: Kysely<DB>, id: string): Promise<BatchView> {
    const r = await sql<{
      id: string; country_id: string; label: string; cutoff_at: Date; status: string; run_requested_at: Date | null; scope: Record<string, unknown>;
      evidence: Record<string, unknown>; summary: Record<string, unknown> | null; created_at: Date; applied_at: Date | null; granted: string; withdrawn: string;
    }>`
      select b.id, b.country_id, b.label, b.cutoff_at, b.status, b.run_requested_at, b.scope, b.evidence, b.summary, b.created_at, b.applied_at,
             (select count(*) from messaging_consents c where c.batch_id = b.id and c.status = 'granted') as granted,
             (select count(*) from messaging_consents c where c.batch_id = b.id and c.status = 'withdrawn' and c.source = 'legacy_undo') as withdrawn
      from consent_migration_batches b where b.id = ${id}::uuid`.execute(tx);
    const b = r.rows[0]!;
    const status = b.status === 'dry_run' && b.run_requested_at ? 'queued' : (b.status as BatchView['status']);
    return {
      id: b.id, countryId: b.country_id, label: b.label, cutoff: new Date(b.cutoff_at.getTime() - 86_400_000).toISOString().slice(0, 10), status,
      undone: Boolean(b.summary && (b.summary as { undo?: unknown }).undo), scope: b.scope, evidence: b.evidence, summary: b.summary,
      events: { granted: Number(b.granted), withdrawn: Number(b.withdrawn) }, createdAt: b.created_at.toISOString(), appliedAt: b.applied_at?.toISOString() ?? null,
    };
  }

  private async exceptionView(tx: Kysely<DB>, x: Row): Promise<ExceptionView> {
    const listed = (x.detail as { persons?: Array<{ personId: string; householdId?: string; refCode?: string }> }).persons ?? (x.person_id ? [{ personId: x.person_id }] : []);
    const names = listed.length
      ? (await sql<{ id: string; name: string | null }>`select id, coalesce(name_ar, name_en) as name from persons where id = any (${listed.map((p) => p.personId)}::uuid[])`.execute(tx)).rows
      : [];
    return {
      id: x.id, countryId: x.country_id, kind: x.kind, status: x.status, batchId: x.batch_id, personId: x.person_id, maskedPhone: maskPhone(x.e164),
      householdIds: x.household_ids,
      persons: listed.map((p) => ({ personId: p.personId, householdId: (p as { householdId?: string }).householdId ?? null, refCode: (p as { refCode?: string }).refCode ?? null, name: names.find((n) => n.id === p.personId)?.name ?? null })),
      detail: stripNumber(x.detail), resolution: x.resolution, createdAt: x.created_at.toISOString(), resolvedAt: x.resolved_at?.toISOString() ?? null,
    };
  }
}

interface BatchRow { id: string; country_id: string; status: string; run_requested_at: Date | null; dry_run_hash: string | null; summary: Record<string, unknown> | null }
interface Row {
  id: string; country_id: string; kind: string; status: 'open' | 'resolved'; batch_id: string | null; person_id: string | null; e164: string | null; household_ids: string[];
  detail: Record<string, unknown>; resolution: Record<string, unknown> | null; created_at: Date; resolved_at: Date | null;
}

/** The detail the exception was stored with carries the full number for the staff screen's own use; the API answers the masked number only. */
const stripNumber = (d: Record<string, unknown>): Record<string, unknown> => {
  const rest = { ...d };
  delete rest.e164;
  delete rest.persons;
  return rest;
};

const lineOf = (r: PlanRow): string => csvLine([r.category, r.ref_code, r.person_id, maskPhone(r.e164)]);

function samplesCsv(rows: PlanRow[]): string {
  const seen = new Map<MigrationCategory, number>();
  const out = [csvLine(['category', 'reference', 'person', 'number'])];
  for (const r of rows) {
    const n = seen.get(r.category) ?? 0;
    if (n >= SAMPLES_PER_CATEGORY) continue;
    seen.set(r.category, n + 1);
    out.push(lineOf(r));
  }
  return out.join('\n') + '\n';
}

export function summarize(rows: PlanRow[]): DryRunSummary {
  const count = (c: MigrationCategory) => rows.filter((r) => r.category === c).length;
  const persons = new Set(rows.map((r) => r.person_id));
  const eligible = new Set(rows.filter((r) => r.category !== 'not_eligible').map((r) => r.person_id));
  const sharedHere = new Map<string, Set<string>>();
  for (const r of rows.filter((x) => x.category === 'grant')) sharedHere.set(r.phone_number_id!, (sharedHere.get(r.phone_number_id!) ?? new Set()).add(r.person_id));
  const across = rows.filter((r) => r.category === 'shared_across_households');
  return {
    totalBeneficiaries: persons.size,
    eligible: eligible.size,
    validPhone: rows.filter((r) => !['not_eligible', 'no_phone', 'invalid_phone'].includes(r.category)).length,
    alreadyConsented: count('already_consented'),
    optedOut: count('opted_out'),
    missingPhone: count('no_phone'),
    invalidPhone: count('invalid_phone'),
    notEligible: count('not_eligible'),
    sharedWithinHousehold: rows.filter((r) => r.category === 'grant' && (sharedHere.get(r.phone_number_id!)?.size ?? 0) > 1).length,
    sharedAcrossHouseholds: across.length,
    sharedAcrossNumbers: new Set(across.map((r) => r.phone_number_id)).size,
    relativeNumber: count('relative_number'),
    ambiguous: count('ambiguous'),
    exceptionResolved: count('exception_resolved'),
    toGrant: count('grant'),
    partlyOptedOutTuples: rows.filter((r) => r.category === 'grant').reduce((n, r) => n + Number(r.blocked), 0),
  };
}
