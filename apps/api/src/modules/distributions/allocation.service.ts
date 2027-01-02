import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { sql, type Kysely } from 'kysely';
import { PgBoss } from 'pg-boss';
import { Money, type CloseInput, type ReopenInput } from '@bms/shared';
import type { DB } from '../../platform/db';
import { withTx, type RequestCtx } from '../../platform/tx';
import { PG_BOSS } from '../notify/notify.service';
import { markDirtyAndRefresh } from '../reporting/refresh';
import { allocate, type Funder, type Group } from './allocation';
import { FieldError } from '../field/field.errors';
import { DistributionError } from './distributions.errors';
import { DistributionsService, type DistributionView } from './distributions.service';

type Currency = DistributionView['currency'];
type MoneyView = { amount: string; currency: Currency };

export interface FundingSummaryRow {
  fundingId: string;
  partnerId: string | null;
  /** null is Third Pillar (the web shows its own name). */
  name: string | null;
  budget: MoneyView | null;
  /** The partner pays for up to this many families instead of up to an amount. */
  familiesLimit: number | null;
  fund: 'zakat' | 'sadaqah' | null;
  covered: MoneyView;
  families: number;
  /** What is left of the budget; null for Third Pillar, which has none. */
  unspent: MoneyView | null;
}
export interface FundingSummary {
  funders: FundingSummaryRow[];
  runNo: number;
  /** false before the distribution closes: the numbers are what a close would store now. */
  stored: boolean;
}

interface Dist { id: string; status: string; currency: Currency; allocation_run: number; }
interface Plan { groups: Group[]; placements: { householdId: string; fundingId: string }[]; unspent: Record<string, bigint>; funders: Funder[] }

const distributionNotFound = () => new NotFoundException({ error: 'distribution_not_found', message: 'This distribution does not exist in this country. Reload the list; it may belong to another country.' });
const mv = (minor: bigint, currency: Currency): MoneyView => ({ amount: Money.fromMinor(minor, currency).toString(), currency });

@Injectable()
export class AllocationService {
  constructor(
    @Inject(DistributionsService) private readonly distributions: DistributionsService,
    @Inject(PG_BOSS) private readonly boss: PgBoss,
  ) {}

  /** The distribution row, locked. Close and reopen take only this lock, in the same order as collections and reversals (distribution first). */
  private async lock(tx: Kysely<DB>, countryId: string, id: string): Promise<Dist> {
    const d = (await sql<Dist>`select id, status, trim(currency) as currency, allocation_run from distributions
      where id = ${id}::uuid and country_id = ${countryId}::uuid for update`.execute(tx)).rows[0];
    if (!d) throw distributionNotFound();
    return d;
  }

  /** Whole households with their pool events in receive order, and the funders in position order. Held-trust events take no part, and of a family that collected twice only the collection that stands for it. */
  private async plan(tx: Kysely<DB>, id: string): Promise<Plan> {
    const ev = (await sql<{ id: string; household_id: string; amount_minor: string; fund: 'zakat' | 'sadaqah'; received_at: string }>`
      select e.id, e.household_id, e.amount_minor::text, e.fund, to_char(ce.received_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US') as received_at
        from assistance_events e join collection_events ce on ce.id = e.collection_id
       where e.distribution_id = ${id}::uuid and e.reverses_event_id is null and e.status = 'recorded'
         and e.funding_source = 'pool'
         and ce.id = (select x.id from collection_events x where x.recipient_id = ce.recipient_id and not x.reversed order by x.duplicate, x.received_at limit 1)
       order by ce.received_at, e.household_id, e.id`.execute(tx)).rows;
    const byHousehold = new Map<string, Group>();
    for (const e of ev) {
      const g = byHousehold.get(e.household_id) ?? { householdId: e.household_id, receivedAt: e.received_at, events: [] };
      g.events.push({ id: e.id, amountMinor: BigInt(e.amount_minor), fund: e.fund });
      byHousehold.set(e.household_id, g);
    }
    const groups = [...byHousehold.values()];
    const funders = (await sql<{ id: string; budget_minor: string | null; families_limit: number | null; fund: 'zakat' | 'sadaqah' | null }>`
      select id, budget_minor::text, families_limit, fund from distribution_funding where distribution_id = ${id}::uuid order by position`.execute(tx)).rows
      .map((f): Funder => ({ fundingId: f.id, fund: f.fund ?? 'sadaqah', budgetMinor: f.budget_minor === null ? null : BigInt(f.budget_minor), familiesLimit: f.families_limit }));
    return { groups, funders, ...allocate(groups, funders) };
  }

  /**
   * Closes the distribution and stores the allocation of the current run, in one transaction. A repeat close (also two at once:
   * the second waits on the lock) returns the stored result and stores nothing.
   */
  close(ctx: RequestCtx, countryId: string, id: string, input: CloseInput, lead = false): Promise<DistributionView> {
    return withTx(ctx, async (tx) => {
      if (input.closeWithMissingFiles === true && !lead) {
        throw new DistributionError('close_files_needs_lead', 'Closing with files still missing needs a Country Manager. Ask a Country Manager, or wait until the phones have sent their files.', { needsPermission: 'approve_overrides' });
      }
      const d = await this.lock(tx, countryId, id);
      if (d.status === 'closed') return this.distributions.load(tx, countryId, id);
      if (d.status === 'cancelled') throw new DistributionError('distribution_cancelled', 'This distribution was cancelled, so it cannot be closed. Create a new distribution instead.');
      if (d.status === 'pending') throw new DistributionError('not_scheduled', 'This distribution is still pending, so it cannot be closed. Schedule it first, record the collections, then close it.');
      const pending = Number((await sql<{ n: string }>`select count(*)::text as n from assistance_events
        where distribution_id = ${id}::uuid and reverses_event_id is null and status = 'recorded' and flag_pending_rate`.execute(tx)).rows[0]!.n);
      if (pending > 0) {
        throw new DistributionError('pending_rate_events', `${pending} collections are waiting for an exchange rate, so the distribution cannot close. Ask Finance to enter the rate, then close again.`, { count: pending });
      }
      // Files taken at handovers that have not reached the server: a close waits for them unless a Country Manager closes anyway, with a reason.
      const missing = (await sql<{ collection_id: string; kind: string }>`select f.collection_id, f.kind from collection_files f join collection_events c on c.id = f.collection_id
        where f.distribution_id = ${id}::uuid and f.uploaded_at is null and not c.reversed order by f.created_at, f.collection_id, f.kind`.execute(tx)).rows
        .map((m) => ({ collectionId: m.collection_id, kind: m.kind }));
      if (missing.length > 0) {
        if (input.closeWithMissingFiles !== true) {
          throw new FieldError('files_pending', `Files still missing: ${missing.length} (signatures, thumbprints, family photos or documents of recorded handovers). They have not reached the server yet, so the distribution was not closed. Ask the staff to connect their phones to the internet and let them send. A Country Manager can close it anyway and give a reason.`, { count: missing.length });
        }
        if (input.reason === undefined) {
          throw new DistributionError('close_files_reason_required', 'Say why the distribution is being closed with files still missing (for example, a phone was lost), then close again.');
        }
      }
      const plan = await this.plan(tx, id);
      const where = new Map(plan.placements.map((p) => [p.householdId, p.fundingId]));
      const rows = plan.groups.flatMap((g) => g.events.map((e) => ({ household_id: g.householdId, event_id: e.id, amount_minor: e.amountMinor.toString(), funding_id: where.get(g.householdId)! })));
      if (rows.length > 0) {
        await sql`insert into distribution_allocations (country_id, distribution_id, run_no, funding_id, household_id, event_id, amount_minor)
          select ${countryId}::uuid, ${id}::uuid, ${d.allocation_run}, r.funding_id, r.household_id, r.event_id, r.amount_minor
            from jsonb_to_recordset(${JSON.stringify(rows)}::jsonb) as r(funding_id uuid, household_id uuid, event_id uuid, amount_minor bigint)`.execute(tx);
      }
      const noSheet = !(await sql`select 1 from signed_sheets where distribution_id = ${id}::uuid and removed_at is null`.execute(tx)).rows.length;
      await sql`update distributions set status = 'closed', closed_at = now(), closed_by = ${ctx.userId}::uuid, closed_without_sheet = ${noSheet},
        files_missing = ${missing.length > 0 ? JSON.stringify(missing) : null}::jsonb where id = ${id}::uuid`.execute(tx);
      await this.distributions.rescheduleReminders(tx, id); // closed: no reminder still waiting goes out
      await sql`select app.audit_business('distribution_closed', ${input.reason ?? null}, ${JSON.stringify({
        distributionId: id, countryId, runNo: d.allocation_run, families: plan.groups.length, events: rows.length, closedWithoutSheet: noSheet, filesMissing: missing.length,
      })}::jsonb)`.execute(tx);
      // a closed distribution changes the dashboard figures: mark them stale and queue a refresh, in this transaction
      await markDirtyAndRefresh(tx, this.boss);
      return this.distributions.load(tx, countryId, id);
    });
  }

  /** Back to scheduled with the next allocation run; earlier runs and every collection stay. `lead` is whether the caller holds approve_overrides. */
  reopen(ctx: RequestCtx, countryId: string, id: string, input: ReopenInput, lead: boolean): Promise<DistributionView> {
    return withTx(ctx, async (tx) => {
      if (!lead) {
        throw new DistributionError('reopen_needs_lead', 'Reopening a closed distribution needs a Country Manager. Ask a Country Manager to reopen it.', { needsPermission: 'approve_overrides' });
      }
      const d = await this.lock(tx, countryId, id);
      if (d.status !== 'closed') throw new DistributionError('not_closed', `This distribution is ${d.status}, not closed, so there is nothing to reopen.`);
      const t = (await sql<{ date: string; late_until: string | null; today: string }>`
        select to_char(d.date, 'YYYY-MM-DD') as date, to_char(d.late_until, 'YYYY-MM-DD') as late_until, to_char((now() at time zone c.time_zone)::date, 'YYYY-MM-DD') as today
          from distributions d join countries c on c.id = d.country_id where d.id = ${id}::uuid`.execute(tx)).rows[0]!;
      const minDate = t.today > t.date ? t.today : t.date;
      let lateUntil = t.late_until;
      if (input.lateUntil !== undefined) {
        if (input.lateUntil < minDate) {
          throw new DistributionError('reopen_date_invalid', `The new last collection date cannot be before ${minDate} (today or the distribution date). Choose ${minDate} or later.`, { minDate });
        }
        lateUntil = input.lateUntil;
      } else if (t.today > (t.late_until ?? t.date)) {
        const until = t.late_until ?? t.date;
        throw new DistributionError('reopen_needs_new_date', `Collections for this distribution ended on ${until}, so reopening it would still refuse every collection. Choose a new last collection date, then reopen.`, { until });
      }
      await sql`update distributions set status = 'scheduled', allocation_run = allocation_run + 1, reopened_at = now(), closed_at = null, closed_by = null,
        closed_without_sheet = false, files_missing = null, late_until = ${lateUntil}::date where id = ${id}::uuid`.execute(tx);
      await this.distributions.rescheduleReminders(tx, id); // scheduled again: late-collection reminders for those still waiting
      await sql`select app.audit_business('distribution_reopened', ${input.reason}, ${JSON.stringify({ distributionId: id, countryId, fromRun: d.allocation_run, toRun: d.allocation_run + 1, oldLateUntil: t.late_until, newLateUntil: lateUntil })}::jsonb)`.execute(tx);
      return this.distributions.load(tx, countryId, id);
    });
  }

  /** Per funder: what was allocated (stored once closed, otherwise what a close would store now), families and what is left. */
  summary(ctx: RequestCtx, countryId: string, id: string): Promise<FundingSummary> {
    return withTx(ctx, async (tx) => {
      const d = (await sql<Dist>`select id, status, trim(currency) as currency, allocation_run from distributions
        where id = ${id}::uuid and country_id = ${countryId}::uuid`.execute(tx)).rows[0];
      if (!d) throw distributionNotFound();
      const stored = d.status === 'closed';
      const covered = new Map<string, { minor: bigint; families: number }>();
      if (stored) {
        const rows = (await sql<{ funding_id: string; minor: string; families: string }>`
          select funding_id, sum(amount_minor)::text as minor, count(distinct household_id)::text as families
            from distribution_allocations where distribution_id = ${id}::uuid and run_no = ${d.allocation_run} group by funding_id`.execute(tx)).rows;
        for (const r of rows) covered.set(r.funding_id, { minor: BigInt(r.minor), families: Number(r.families) });
      } else {
        const plan = await this.plan(tx, id);
        const where = new Map(plan.placements.map((p) => [p.householdId, p.fundingId]));
        for (const g of plan.groups) {
          const f = where.get(g.householdId)!;
          const c = covered.get(f) ?? { minor: 0n, families: 0 };
          c.minor += g.events.reduce((s, e) => s + e.amountMinor, 0n);
          c.families += 1;
          covered.set(f, c);
        }
      }
      const funding = (await sql<{ id: string; partner_id: string | null; name: string | null; budget_minor: string | null; families_limit: number | null; fund: 'zakat' | 'sadaqah' | null }>`
        select f.id, f.partner_id, p.name, f.budget_minor::text, f.families_limit, f.fund from distribution_funding f left join partners p on p.id = f.partner_id
         where f.distribution_id = ${id}::uuid order by f.position`.execute(tx)).rows;
      return {
        runNo: d.allocation_run, stored,
        funders: funding.map((f): FundingSummaryRow => {
          const c = covered.get(f.id) ?? { minor: 0n, families: 0 };
          const budget = f.budget_minor === null ? null : BigInt(f.budget_minor);
          return {
            fundingId: f.id, partnerId: f.partner_id, name: f.name, fund: f.fund,
            budget: budget === null ? null : mv(budget, d.currency), familiesLimit: f.families_limit, covered: mv(c.minor, d.currency), families: c.families,
            unspent: budget === null ? null : mv(budget - c.minor, d.currency),
          };
        }),
      };
    });
  }
}
