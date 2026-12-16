import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { sql, type Kysely } from 'kysely';
import {
  CreateExportSchema, ExportDataSchema, ExportSchema, JOB_RETENTION_SECONDS, REPORT_PDF_QUEUE, SnapshotFiguresSchema,
  combineFigures, exportFileName, periodRange, refinePeriod, stripDistinct, todayIn,
  type CreateExportInput, type Export, type ExportData, type PermissionName, type Period, type SnapshotFigures,
} from '@bms/shared';
import { PgBoss } from 'pg-boss';
import type { DB } from '../../platform/db';
import { pgCode } from '../../platform/errors';
import { withTx, type RequestCtx } from '../../platform/tx';
import { FILE_STORE, type FileStore } from '../families/file-store';
import { HouseholdsService } from '../families/households.service';
import { PermissionsService } from '../identity/permissions.service';
import { MoneyReadService } from '../money/money-read.service';
import { APP_BASE_URL } from '../notify/notify.adapters';
import { kyselyBossDb, NotifyService, PG_BOSS } from '../notify/notify.service';
import { ReportingError } from './reporting.errors';

/** Any one of these lets a user print a statement (the same list as the ledger's CSV). */
export const LEDGER_ANY = ['ledger_record_spend', 'ledger_payout_revoke'] as ['ledger_record_spend', 'ledger_payout_revoke'];
export const MAX_ACTIVE_EXPORTS = 3;
/** The 21st export in a rolling 24 hours raises the alert. */
export const EXPORT_ALERT_AT = 21;
const LIST_LIMIT = 10;
const KEEP_DAYS = 7;

interface CountryRow { id: string; code: string; name: string; timeZone: string; locked: boolean }
type Lang = 'ar' | 'en';
type Source = { from: string; to: string; asOf: Date; figures: SnapshotFigures };

interface ExportDbRow {
  id: string; kind: 'dashboard' | 'statement'; status: 'queued' | 'running' | 'done' | 'failed'; file_name: string; created_at: Date; finished_at: Date | null;
  data_as_of: Date; error: string | null; error_params: Record<string, string | number> | null; s3_key: string | null; expires_at: Date | null;
  country_ids: string[]; expired: boolean;
}

const cols = sql`id, kind, status, file_name, created_at, finished_at, data_as_of, error, error_params, s3_key, expires_at, country_ids, (expires_at is not null and expires_at < now()) as expired`;
const notFound = () => new ReportingError('export_not_found', 'This export does not exist, or it was requested by someone else. Only the person who requested an export can open it.');
const periodInvalid = () => new ReportingError('period_invalid', 'The period cannot be used: a custom range starts on or before its end, ends today or earlier, and covers at most 366 days.', { maxDays: 366 });

const toView = (r: ExportDbRow): Export => ExportSchema.parse({
  id: r.id, kind: r.kind, status: r.status, fileName: r.file_name, createdAt: r.created_at.toISOString(),
  ...(r.finished_at ? { finishedAt: r.finished_at.toISOString() } : {}), dataAsOf: r.data_as_of.toISOString(),
  ...(r.error ? { error: r.error } : {}), ...(r.error_params ? { errorParams: r.error_params } : {}),
});

/** Request, freeze, status, list and download of PDF exports (Phase 4a, calls 12 to 15 and 20). */
@Injectable()
export class ExportsService {
  constructor(
    @Inject(PermissionsService) private readonly perms: PermissionsService,
    @Inject(MoneyReadService) private readonly money: MoneyReadService,
    @Inject(HouseholdsService) private readonly households: HouseholdsService,
    @Inject(NotifyService) private readonly notify: NotifyService,
    @Inject(PG_BOSS) private readonly boss: PgBoss,
    @Inject(FILE_STORE) private readonly files: FileStore,
    @Inject(APP_BASE_URL) private readonly baseUrl: string,
  ) {}

  /** The body validated: each refusal that has its own code gets it; anything else is the plain 422. */
  private parse(raw: unknown): CreateExportInput {
    const r = CreateExportSchema.safeParse(raw);
    if (r.success) return r.data;
    const issues = r.error.issues;
    const at = (name: string) => issues.some((i) => i.path[0] === name);
    if (at('displayTimeZone')) throw new ReportingError('time_zone_invalid', 'displayTimeZone must be an IANA time zone name such as Africa/Cairo or Asia/Calcutta.');
    if (at('sections')) {
      throw new ReportingError('sections_required', 'Choose at least one section to include in the report, each one only once.');
    }
    if (issues.some((i) => i.path[0] === 'countryIds' && i.code === 'custom')) throw new ReportingError('countries_duplicate', 'The same country was chosen more than once. Choose each country only once.');
    if (at('period')) throw periodInvalid();
    throw r.error;
  }

  private async countries(tx: Kysely<DB>, ids: string[], lang: Lang): Promise<Map<string, CountryRow>> {
    const r = await sql<{ id: string; code: string; name_ar: string; name_en: string; time_zone: string; locked_at: Date | null }>`
      select id, code, name_ar, name_en, time_zone, locked_at from countries where id = any (${ids}::uuid[])`.execute(tx);
    return new Map(r.rows.map((c) => [c.id, { id: c.id, code: c.code, name: lang === 'ar' ? c.name_ar : c.name_en, timeZone: c.time_zone, locked: c.locked_at !== null }]));
  }

  /** Locked first (423 for every role, a System Admin included), then the permission in every country (403 naming the first one lacking it). */
  private async requireCountries(ctx: RequestCtx, ids: string[], countries: Map<string, CountryRow>, anyOf: PermissionName[]): Promise<void> {
    for (const id of ids) {
      const c = countries.get(id);
      if (c?.locked) throw new ReportingError('country_locked', `${c.name} is locked, so nothing can be exported from it. Ask a System Admin to unlock it.`, { countryName: c.name });
    }
    for (const id of ids) {
      const inScope = countries.has(id) && ctx.countryIds.includes(id);
      let ok = false;
      for (const p of anyOf) if (inScope && !ok && (await this.perms.can(ctx.userId, id, p))) ok = true;
      if (!ok) {
        const countryName = countries.get(id)?.name ?? id;
        const needsPermission = anyOf[0]!;
        throw new ReportingError('permission_needed', `You need the ${needsPermission} permission in ${countryName}. Ask a Country Manager or System Admin to grant it, or leave that country out.`, { needsPermission, countryName });
      }
    }
  }

  /** POST /reports/exports: the whole request in one transaction (the caller's idempotent one). */
  async create(ctx: RequestCtx, raw: unknown, headerCountry: string, now = new Date()): Promise<{ id: string }> {
    const input = this.parse(raw);
    const ids = input.kind === 'dashboard' ? input.countryIds : [headerCountry.toLowerCase()];
    const requiredAny: PermissionName[] = input.kind === 'dashboard' ? ['export'] : LEDGER_ANY;
    return withTx(ctx, async (tx) => {
      // 1. one request at a time per user: the limit and the 21st-export count below cannot be raced
      await sql`select pg_advisory_xact_lock(hashtext(${`report_export:${ctx.userId}`}))`.execute(tx);
      // 2. lock and permission
      const countries = await this.countries(tx, ids, input.lang);
      await this.requireCountries(ctx, ids, countries, requiredAny);
      // 3. at most three at once
      const active = await sql<{ n: string }>`select count(*)::text as n from report_exports where requested_by = ${ctx.userId}::uuid and status in ('queued', 'running')`.execute(tx);
      if (Number(active.rows[0]!.n) >= MAX_ACTIVE_EXPORTS) {
        throw new ReportingError('export_limit', `You already have ${MAX_ACTIVE_EXPORTS} exports waiting or running. Wait for one to finish, then request again.`, { max: MAX_ACTIVE_EXPORTS });
      }
      // 4. freeze what the report will show
      const frozen = input.kind === 'dashboard'
        ? await this.freezeDashboard(tx, input, countries, now)
        : await this.freezeStatement(ctx, input, ids[0]!);
      // 5. the export row
      const inserted = await sql<{ id: string }>`
        insert into report_exports (kind, country_ids, required_any, params, lang, display_time_zone, file_name, report_data, data_as_of, resolved_periods, schema_version, calc_version)
        values (${input.kind}, ${ids}::uuid[], ${requiredAny}::text[], ${JSON.stringify(input)}::jsonb, ${input.lang}, ${input.displayTimeZone}, ${frozen.fileName},
                ${JSON.stringify(frozen.data)}::jsonb, ${frozen.asOf.toISOString()}::timestamptz, ${frozen.resolved ? JSON.stringify(frozen.resolved) : null}::jsonb,
                ${frozen.data.schemaVersion}, ${frozen.calcVersion})
        returning id`.execute(tx);
      const id = inserted.rows[0]!.id;
      // 6. the audit entry: ids only, never a name
      const context = input.kind === 'dashboard'
        ? { exportId: id, kind: input.kind, countryIds: ids, period: input.period, resolvedPeriods: frozen.resolved, sections: input.sections, calcVersion: frozen.calcVersion }
        : { exportId: id, kind: input.kind, countryIds: ids, personId: input.personId };
      await sql`select app.audit_business('export_requested', null, ${JSON.stringify(context)}::jsonb)`.execute(tx);
      // 7. heavy use: the 21st in 24 hours tells every active System Admin, once per 24 hours
      const recent = await sql<{ n: string }>`select count(*)::text as n from report_exports where requested_by = ${ctx.userId}::uuid and created_at > now() - interval '24 hours'`.execute(tx);
      const count = Number(recent.rows[0]!.n);
      if (count >= EXPORT_ALERT_AT) await this.alertAdmins(tx, ctx.userId, count, id);
      // 8. the job, in the same transaction
      const jobId = await this.boss.send(REPORT_PDF_QUEUE, { exportId: id }, { db: kyselyBossDb(tx), deleteAfterSeconds: JOB_RETENTION_SECONDS }).catch((e: unknown) => {
        if (/does not exist/i.test(String((e as Error)?.message))) throw new ReportingError('pdf_unavailable', 'PDF exports are not ready yet because the report service has not started. Try again in a few minutes; if it persists, tell the system administrator.');
        throw e;
      });
      if (!jobId) throw new Error('pg-boss did not accept the export job');
      await sql`select app.report_export_set_job(${id}::uuid, ${jobId}::uuid)`.execute(tx);
      return { id };
    });
  }

  private async alertAdmins(tx: Kysely<DB>, userId: string, count: number, exportId: string): Promise<void> {
    const r = await sql<{ report_export_threshold_alert: string }>`select app.report_export_threshold_alert(${userId}::uuid, ${count}::int)`.execute(tx);
    if (r.rows.length === 0) return;
    const ids = [userId, ...r.rows.map((x) => x.report_export_threshold_alert)];
    const people = new Map((await sql<{ id: string; name_en: string; name_ar: string | null; locale: Lang }>`select id, name_en, name_ar, locale from users where id = any (${ids}::uuid[])`.execute(tx)).rows.map((u) => [u.id, u]));
    const actor = people.get(userId);
    for (const row of r.rows) {
      const admin = row.report_export_threshold_alert;
      // the email names who exported, in the recipient's language (a staff name, never beneficiary data)
      const actorName = actor ? (people.get(admin)?.locale === 'ar' && actor.name_ar ? actor.name_ar : actor.name_en) : '';
      await this.notify.queueStaffEmail(tx, {
        userId: admin, template: 'export_threshold', vars: { link: this.baseUrl, count, actorName }, idempotencyKey: `export_threshold:${admin}:${userId}:${exportId}`,
      });
    }
  }

  // ------------------------------------------------------------------------------------------------------ freezing (call 12)

  private async freezeDashboard(
    tx: Kysely<DB>, input: Extract<CreateExportInput, { kind: 'dashboard' }>, countries: Map<string, CountryRow>, now: Date,
  ): Promise<{ data: ExportData; fileName: string; asOf: Date; calcVersion: number; resolved: Array<{ countryId: string; from: string; to: string }> }> {
    const ids = input.countryIds;
    const today = new Map(ids.map((id) => [id, todayIn(countries.get(id)!.timeZone, now)]));
    const period: Period = input.period;
    if (period.kind === 'custom') for (const id of ids) if (!refinePeriod(today.get(id)!).safeParse(period).success) throw periodInvalid();

    const sources = new Map<string, Source>();
    const live = async (list: string[], range: (id: string) => { from: string; to: string }, same: boolean) => {
      for (const group of same ? [list] : list.map((id) => [id])) {
        if (group.length === 0) continue;
        const { from, to } = range(group[0]!);
        let rows: Array<{ country_id: string; figures: unknown }>;
        try {
          rows = (await sql<{ country_id: string; figures: unknown }>`select country_id, figures from app.report_figures_api(${group}::uuid[], ${from}::date, ${to}::date)`.execute(tx)).rows;
        } catch (e) {
          if (pgCode(e) === '42501') {
            throw new ReportingError('permission_needed', 'You need the dashboard permission in every country of the report. Ask a Country Manager or System Admin to grant it.', { needsPermission: 'dashboard', countryName: group.map((id) => countries.get(id)?.name ?? id).join(', ') });
          }
          throw e;
        }
        for (const r of rows) sources.set(r.country_id, { from, to, asOf: now, figures: SnapshotFiguresSchema.parse(r.figures) });
      }
    };

    if (period.kind === 'custom') {
      const { from, to } = periodRange(period, '');
      await live(ids, () => ({ from, to }), true);
    } else {
      const kind = period.kind;
      const pinned = new Map((input.snapshotVersions ?? []).map((v) => [v.countryId, v.version]));
      type Snap = { country_id: string; as_of: Date; from: string; to: string; figures: unknown };
      for (const id of ids) {
        const version = pinned.get(id);
        let snap: Snap | undefined;
        if (version !== undefined) {
          // exactly the version on screen; no longer kept (or never existed) is stale
          if (/^\d{1,18}$/.test(version)) {
            snap = (await sql<Snap>`
              select country_id, as_of, period_from::text as "from", period_to::text as "to", figures
              from report_snapshots where country_id = ${id}::uuid and period_kind = ${kind} and version = ${version}::bigint`.execute(tx)).rows[0];
          }
          if (!snap) throw new ReportingError('snapshot_stale', 'The figures on your screen are older than the saved versions that are kept (24 hours). Reload the dashboard, then export again.');
        } else {
          snap = (await sql<Snap>`
            select country_id, as_of, period_from::text as "from", period_to::text as "to", figures
            from report_snapshots_latest where country_id = ${id}::uuid and period_kind = ${kind}`.execute(tx)).rows[0];
        }
        if (snap) sources.set(id, { from: snap.from, to: snap.to, asOf: snap.as_of, figures: SnapshotFiguresSchema.parse(snap.figures) });
      }
      const missing = ids.filter((id) => !sources.has(id));
      await live(missing, (id) => periodRange(period, today.get(id)!), false);
    }

    const rows = ids.map((id) => ({ c: countries.get(id)!, s: sources.get(id)! }));
    const oldest = rows.reduce((a, r) => (r.s.asOf < a ? r.s.asOf : a), rows[0]!.s.asOf);
    const combined = stripDistinct(combineFigures(rows.map((r) => r.s.figures)));
    const sameRange = rows.every((r) => r.s.from === rows[0]!.s.from && r.s.to === rows[0]!.s.to);
    const data = ExportDataSchema.parse({
      schemaVersion: 1, kind: 'dashboard', calcVersion: combined.calcVersion, lang: input.lang, displayTimeZone: input.displayTimeZone, sections: input.sections,
      asOf: oldest.toISOString(), sameRange,
      countries: rows.map(({ c, s }) => ({ countryId: c.id, code: c.code, name: c.name, from: s.from, to: s.to, asOf: s.asOf.toISOString(), figures: stripDistinct(s.figures) })),
      combined,
    });
    return {
      data, asOf: oldest, calcVersion: combined.calcVersion, resolved: rows.map(({ c, s }) => ({ countryId: c.id, from: s.from, to: s.to })),
      fileName: exportFileName('dashboard', { period }, todayIn(input.displayTimeZone, now)),
    };
  }

  private async freezeStatement(
    ctx: RequestCtx, input: Extract<CreateExportInput, { kind: 'statement' }>, countryId: string,
  ): Promise<{ data: ExportData; fileName: string; asOf: Date; calcVersion: null; resolved: null }> {
    const header = await this.households.statementHeader(ctx, countryId, input.personId, input.lang);
    if (!header) {
      throw new NotFoundException({ error: 'person_not_found', personId: input.personId, message: 'This person does not exist in the selected country. Check the country you are working in.' });
    }
    const { columns, rows } = await this.money.statementRows(ctx, countryId, input.personId, input.lang);
    const now = new Date();
    const data = ExportDataSchema.parse({
      schemaVersion: 1, kind: 'statement', lang: input.lang, displayTimeZone: input.displayTimeZone, familyRef: header.refCode ?? '', personName: header.name,
      asOf: now.toISOString(), columns, rows,
    });
    return { data, asOf: now, calcVersion: null, resolved: null, fileName: exportFileName('statement', header.refCode ? { ref: header.refCode } : {}, todayIn(input.displayTimeZone, now)) };
  }

  // ------------------------------------------------------------------------------------------------------------------- reads

  async list(ctx: RequestCtx): Promise<Export[]> {
    return withTx(ctx, async (tx) => {
      const r = await sql<ExportDbRow>`select ${cols} from report_exports order by created_at desc, id desc limit ${LIST_LIMIT}`.execute(tx);
      return r.rows.map(toView);
    });
  }

  private async one(tx: Kysely<DB>, id: string): Promise<ExportDbRow> {
    const r = (await sql<ExportDbRow>`select ${cols} from report_exports where id = ${id}::uuid`.execute(tx)).rows[0];
    if (!r) throw notFound(); // RLS hides another user's export
    return r;
  }

  async get(ctx: RequestCtx, id: string): Promise<Export> {
    return withTx(ctx, async (tx) => toView(await this.one(tx, id)));
  }

  /** A short-lived link to the file. Every stage of the lifecycle is checked again: ready, not expired, not locked, still permitted. */
  async download(ctx: RequestCtx, id: string): Promise<{ url: string }> {
    return withTx(ctx, async (tx) => {
      const x = await this.one(tx, id);
      if (x.status !== 'done') {
        throw new ReportingError('export_not_ready', `The file is not ready (it is ${x.status}). Wait until the export is done, then download it.`, { status: x.status });
      }
      if (x.expired || !x.s3_key) {
        throw new ReportingError('export_expired', `The file is no longer kept: exports are kept for ${KEEP_DAYS} days. Request the export again.`, { days: KEEP_DAYS });
      }
      const g = (await sql<{ ok: boolean; error: string | null; params: Record<string, unknown> }>`select ok, error, params from app.report_export_guard_api(${id}::uuid)`.execute(tx)).rows[0]!;
      if (!g.ok) {
        if (g.error === 'country_locked') {
          throw new ReportingError('country_locked', `${String(g.params.countryName)} is locked, so its exports cannot be downloaded. Ask a System Admin to unlock it.`, { countryName: g.params.countryName });
        }
        if (g.error === 'permission_revoked') {
          throw new ReportingError('permission_revoked', `You no longer have permission to export from ${String(g.params.countryName)}. Ask a Country Manager or System Admin to grant it again.`, { countryName: g.params.countryName });
        }
        throw notFound();
      }
      const url = await this.files.presignGet(x.s3_key, x.file_name);
      await sql`select app.audit_business('export_downloaded', null, ${JSON.stringify({ exportId: id, kind: x.kind, countryIds: x.country_ids })}::jsonb)`.execute(tx);
      return { url };
    });
  }
}

