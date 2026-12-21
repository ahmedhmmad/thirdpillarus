import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import {
  DashboardQuerySchema, DashboardResponseSchema, InsightsDashboardSchema, ReachDashboardSchema, RecentSchema, SnapshotFiguresSchema, MAX_PERIOD_DAYS,
  combineFigures, periodRange, refinePeriod, stripDistinct, todayIn,
  type DashboardResponse, type InsightsDashboard, type InsightsFigures, type OutsideAidRange, type Period, type ReachDashboard, type ReachFigures, type Recent, type SnapshotFigures,
} from '@bms/shared';
import { pgCode } from '../../platform/errors';
import { withTx, type RequestCtx } from '../../platform/tx';
import { ReviewService } from '../families/review.service';
import { PermissionsService } from '../identity/permissions.service';
import { AssistanceService } from '../money/assistance.service';
import { ReportingError } from './reporting.errors';

type Rng = 'year' | 'all';

/** Standard-period figures older than this are shown as stale (call 10a); the refresh worker runs far more often. */
export const STALE_AFTER_MS = 45 * 60_000;
const RECENT_EVENTS = 10;
const PENDING_APPLICATIONS = 4;

export type Lang = 'ar' | 'en';
export interface CountryRow { id: string; code: string; name: string; currency: string; timeZone: string; locked: boolean }

const asArray = (v: unknown): unknown[] => (Array.isArray(v) ? v : v === undefined ? [] : [v]);

/**
 * `countryIds` as the query carries it: repeated (`countryIds=a&countryIds=b`) and/or comma separated (`countryIds=a,b`).
 * Ids are lower-cased so the same id in two spellings counts as a duplicate.
 */
export function parseCountryIds(raw: unknown): unknown[] {
  return asArray(raw).flatMap((v) => (typeof v === 'string' ? v.split(',').map((s) => s.trim().toLowerCase()).filter((s) => s !== '') : [v]));
}

const periodInvalid = () =>
  new ReportingError('period_invalid', `The period cannot be used: a custom range starts on or before its end, ends today or earlier, and covers at most ${MAX_PERIOD_DAYS} days.`, { maxDays: MAX_PERIOD_DAYS });

function duplicates(ids: unknown[]): boolean {
  return new Set(ids).size !== ids.length;
}

@Injectable()
export class DashboardService {
  constructor(
    @Inject(PermissionsService) private readonly perms: PermissionsService,
    @Inject(ReviewService) private readonly review: ReviewService,
    @Inject(AssistanceService) private readonly assistance: AssistanceService,
  ) {}

  /** The query validated: duplicates are their own refusal, a bad period is period_invalid, anything else a plain 422. */
  private parse(raw: Record<string, unknown>) {
    const ids = parseCountryIds(raw.countryIds);
    if (duplicates(ids)) throw new ReportingError('countries_duplicate', 'The same country was chosen more than once. Choose each country only once.');
    const kind = raw.period;
    const period = kind === 'custom' ? { kind, from: raw.from, to: raw.to } : { kind };
    const r = DashboardQuerySchema.safeParse({ countryIds: ids, period });
    if (!r.success) {
      if (r.error.issues.some((i) => i.path[0] === 'period')) throw periodInvalid();
      throw r.error;
    }
    return r.data;
  }

  private async countryRows(ctx: RequestCtx, ids: string[], lang: Lang): Promise<Map<string, CountryRow>> {
    const r = await withTx(ctx, (tx) => sql<{ id: string; code: string; name_ar: string; name_en: string; currency: string; time_zone: string; locked_at: Date | null }>`
      select id, code, name_ar, name_en, currency, time_zone, locked_at from countries where id = any (${ids}::uuid[])`.execute(tx));
    return new Map(r.rows.map((c) => [c.id, { id: c.id, code: c.code, name: lang === 'ar' ? c.name_ar : c.name_en, currency: c.currency, timeZone: c.time_zone, locked: c.locked_at !== null }]));
  }

  /** One refusal for a country the user cannot read with `permission`: names the country and the permission (errors.permission_needed). */
  private denied(permission: string, countries: Map<string, CountryRow>, id: string): ReportingError {
    const countryName = countries.get(id)?.name ?? id;
    return new ReportingError('permission_needed', `You need the ${permission} permission in ${countryName}. Ask a Country Manager or System Admin to grant it, or leave that country out.`, { needsPermission: permission, countryName });
  }

  /**
   * A locked country is dropped from a non-admin's session scope (a System Admin keeps it, so an admin still reads it): that is 423
   * country_locked naming it, not a missing permission. Any other country outside the session stays permission_needed.
   */
  private lockedRefusal(ctx: RequestCtx, countries: Map<string, CountryRow>, id: string): ReportingError | undefined {
    const c = countries.get(id);
    if (!c?.locked || ctx.countryIds.includes(id)) return undefined;
    return new ReportingError('country_locked', `${c.name} is locked, so it cannot be read. Ask a System Admin to unlock it.`, { countryName: c.name });
  }

  /** Every listed country must be in the session's scope and grant `permission` (the route guard only checks the header's country). */
  private async requireEvery(ctx: RequestCtx, ids: string[], countries: Map<string, CountryRow>, permission: 'dashboard'): Promise<void> {
    for (const id of ids) {
      const locked = this.lockedRefusal(ctx, countries, id);
      if (locked) throw locked;
      if (!countries.has(id) || !ctx.countryIds.includes(id) || !(await this.perms.can(ctx.userId, id, permission))) throw this.denied(permission, countries, id);
    }
  }

  async dashboard(ctx: RequestCtx, raw: Record<string, unknown>, lang: Lang, now = new Date()): Promise<DashboardResponse> {
    const q = this.parse(raw);
    const ids = q.countryIds;
    const countries = await this.countryRows(ctx, ids, lang);
    await this.requireEvery(ctx, ids, countries, 'dashboard');

    const today = new Map(ids.map((id) => [id, todayIn(countries.get(id)!.timeZone, now)]));
    if (q.period.kind === 'custom') {
      for (const id of ids) if (!refinePeriod(today.get(id)!).safeParse(q.period).success) throw periodInvalid();
    }

    type Source = { from: string; to: string; asOf: Date; version: string | null; figures: SnapshotFigures };
    const sources = new Map<string, Source>();
    try {
      await withTx(ctx, async (tx) => {
        const live = async (list: string[], from: (id: string) => string, to: (id: string) => string, same: boolean) => {
          // custom: one call for every country (one range); a standard period missing its snapshot: one call per country, each in its own range
          const groups = same ? [list] : list.map((id) => [id]);
          for (const g of groups) {
            const r = await sql<{ country_id: string; figures: unknown }>`
              select country_id, figures from app.report_figures_api(${g}::uuid[], ${from(g[0]!)}::date, ${to(g[0]!)}::date)`.execute(tx);
            for (const row of r.rows) {
              sources.set(row.country_id, { from: from(row.country_id), to: to(row.country_id), asOf: now, version: null, figures: SnapshotFiguresSchema.parse(row.figures) });
            }
          }
        };
        if (q.period.kind === 'custom') {
          const { from, to } = periodRange(q.period, '');
          await live(ids, () => from, () => to, true);
          return;
        }
        const kind = q.period.kind;
        const snaps = await sql<{ country_id: string; version: string; as_of: Date; from: string; to: string; figures: unknown }>`
          select country_id, version::text, as_of, period_from::text as "from", period_to::text as "to", figures
          from report_snapshots_latest where country_id = any (${ids}::uuid[]) and period_kind = ${kind}`.execute(tx);
        for (const s of snaps.rows) {
          sources.set(s.country_id, { from: s.from, to: s.to, asOf: s.as_of, version: s.version, figures: SnapshotFiguresSchema.parse(s.figures) });
        }
        const missing = ids.filter((id) => !sources.has(id));
        const range = (id: string) => periodRange(q.period as Period, today.get(id)!);
        await live(missing, (id) => range(id).from, (id) => range(id).to, false);
      });
    } catch (e) {
      // defence in depth: the database applies the same permission check, so a refusal there is the same refusal here
      if (pgCode(e) === '42501') {
        const names = ids.map((id) => countries.get(id)?.name ?? id).join(', ');
        throw new ReportingError('permission_needed', `You need the dashboard permission in every country asked for (${names}). Ask a Country Manager or System Admin to grant it.`, { needsPermission: 'dashboard', countryName: names });
      }
      throw e;
    }

    const rows = ids.map((id) => ({ c: countries.get(id)!, s: sources.get(id)! }));
    const oldest = rows.reduce((a, r) => (r.s.asOf < a ? r.s.asOf : a), rows[0]!.s.asOf);
    const stale = q.period.kind !== 'custom' && rows.some((r) => r.s.version !== null && now.getTime() - r.s.asOf.getTime() > STALE_AFTER_MS);
    const sameRange = rows.every((r) => r.s.from === rows[0]!.s.from && r.s.to === rows[0]!.s.to);
    const body = {
      countries: rows.map(({ c, s }) => ({
        countryId: c.id, code: c.code, name: c.name, currency: c.currency, timeZone: c.timeZone,
        from: s.from, to: s.to, asOf: s.asOf.toISOString(), snapshotVersion: s.version, figures: stripDistinct(s.figures),
      })),
      combined: { asOf: oldest.toISOString(), sameRange, figures: stripDistinct(combineFigures(rows.map((r) => r.s.figures))) },
      stale,
    };
    // strict: a field that is not in the contract (the internal id sets) can never leave
    return DashboardResponseSchema.parse(body);
  }

  /**
   * The messaging and public-apply tiles: this UTC month's messages sent and failed, spend, invitations sent and submitted, and the public
   * applications (from an invitation or the public link) waiting for review. Read live (they are small counts), only for countries the user
   * holds `dashboard` in, one set of figures per country and their sum.
   */
  async reach(ctx: RequestCtx, raw: Record<string, unknown>, lang: Lang): Promise<ReachDashboard> {
    const ids = parseCountryIds(raw.countryIds);
    if (duplicates(ids)) throw new ReportingError('countries_duplicate', 'The same country was chosen more than once. Choose each country only once.');
    const parsed = DashboardQuerySchema.pick({ countryIds: true }).parse({ countryIds: ids });
    const countries = await this.countryRows(ctx, parsed.countryIds, lang);
    await this.requireEvery(ctx, parsed.countryIds, countries, 'dashboard');
    const month = new Date().toISOString().slice(0, 7);
    const rows = await withTx(ctx, async (tx) => {
      const r = await sql<{ country_id: string; sent: number; failed: number; spend: string; inv_sent: number; inv_submitted: number; awaiting: number }>`
        select c.id as country_id,
          (select count(*)::int from outbox_messages o where o.country_id = c.id and o.recipient_kind = 'household' and o.created_at >= ${month + '-01'}::date
             and o.status in ('accepted', 'sent', 'delivered', 'read')) as sent,
          (select count(*)::int from outbox_messages o where o.country_id = c.id and o.recipient_kind = 'household' and o.created_at >= ${month + '-01'}::date
             and o.status in ('failed', 'undelivered')) as failed,
          (select coalesce(sum(b.spent_micros), 0)::text from messaging_budget_months b where b.country_id = c.id and b.month = ${month + '-01'}::date) as spend,
          (select count(*)::int from invitations i where i.country_id = c.id and i.created_at >= ${month + '-01'}::date) as inv_sent,
          (select count(*)::int from invitations i where i.country_id = c.id and i.created_at >= ${month + '-01'}::date and i.status = 'submitted') as inv_submitted,
          (select count(*)::int from review_items r join households h on h.id = r.household_id
            where r.country_id = c.id and r.kind = 'application' and r.status = 'open' and h.intake_source in ('invitation', 'public_link')) as awaiting
        from countries c where c.id = any (${parsed.countryIds}::uuid[])`.execute(tx);
      return new Map(r.rows.map((x) => [x.country_id, x]));
    });
    const figures = (id: string): ReachFigures => {
      const x = rows.get(id);
      return {
        messagesSent: x?.sent ?? 0, messagesFailed: x?.failed ?? 0, spendUsd: Math.round(Number(x?.spend ?? 0) / 10_000) / 100,
        invitationsSent: x?.inv_sent ?? 0, invitationsSubmitted: x?.inv_submitted ?? 0, publicApplicationsAwaiting: x?.awaiting ?? 0,
      };
    };
    const per = parsed.countryIds.map((id) => ({ countryId: id, code: countries.get(id)!.code, name: countries.get(id)!.name, figures: figures(id) }));
    const sum = (k: keyof ReachFigures) => per.reduce((a, c) => a + c.figures[k], 0);
    const combined: ReachFigures = {
      messagesSent: sum('messagesSent'), messagesFailed: sum('messagesFailed'), spendUsd: Math.round(sum('spendUsd') * 100) / 100,
      invitationsSent: sum('invitationsSent'), invitationsSubmitted: sum('invitationsSubmitted'), publicApplicationsAwaiting: sum('publicApplicationsAwaiting'),
    };
    return ReachDashboardSchema.parse({ month, countries: per, combined });
  }

  /**
   * The "By tag", "Outside aid reported" and "Possible same home" blocks, read live and only for countries the user holds `dashboard` in.
   * Tags are visible to staff, so counting people per tag is allowed; the counts come from person_tags only, never from medical answers.
   * Outside aid counts entries running today (no end date, or an end date not yet passed); same-home counts reviews still open.
   */
  async insights(ctx: RequestCtx, raw: Record<string, unknown>, lang: Lang): Promise<InsightsDashboard> {
    const ids = parseCountryIds(raw.countryIds);
    if (duplicates(ids)) throw new ReportingError('countries_duplicate', 'The same country was chosen more than once. Choose each country only once.');
    const parsed = DashboardQuerySchema.pick({ countryIds: true }).parse({ countryIds: ids });
    const countries = await this.countryRows(ctx, parsed.countryIds, lang);
    await this.requireEvery(ctx, parsed.countryIds, countries, 'dashboard');
    const { tags, aid, homes, ranges, types, totals } = await withTx(ctx, async (tx) => {
      const t = await sql<{ country_id: string; key: string; name: string; people: number; sort_order: number }>`
        select pt.country_id, t.key, t.sort_order, case when ${lang} = 'ar' then t.name_ar else t.name_en end as name, count(*)::int as people
        from person_tags pt join tags t on t.id = pt.tag_id join persons p on p.id = pt.person_id and p.country_id = pt.country_id
        where pt.country_id = any (${parsed.countryIds}::uuid[]) and t.active and not coalesce(p.deceased, false)
        group by pt.country_id, t.key, t.name_ar, t.name_en, t.sort_order order by t.sort_order, t.key`.execute(tx);
      const a = await sql<{ country_id: string; households: number; entries: number }>`
        select o.country_id, count(distinct o.household_id)::int as households, count(*)::int as entries
        from outside_aid_entries o
        join countries c on c.id = o.country_id
        where o.country_id = any (${parsed.countryIds}::uuid[])
          and o.from_date <= (now() at time zone c.time_zone)::date and (o.to_date is null or o.to_date >= (now() at time zone c.time_zone)::date)
        group by o.country_id`.execute(tx);
      // The two ranges side by side (rng), each per country and for all the chosen countries together (country_id null),
      // so organisations named in two countries are counted once in the combined figure.
      const entries = sql`
        with base as (
          select o.country_id, o.household_id, lower(trim(o.organisation)) as org, trim(o.aid_type) as aid_type, o.from_date, o.to_date,
            (now() at time zone c.time_zone)::date as today
          from outside_aid_entries o join countries c on c.id = o.country_id
          where o.country_id = any (${parsed.countryIds}::uuid[]))
        select 'all' as rng, country_id, household_id, org, aid_type from base
        union all
        select 'year', country_id, household_id, org, aid_type from base
        where from_date <= today and (to_date is null or to_date > (today - interval '12 months')::date)`;
      const ranges = await sql<{ rng: Rng; country_id: string | null; households: number; organisations: number; people: number }>`
        with e as (${entries}), hh as (select distinct rng, country_id, household_id from e),
        ppl as (
          select hh.rng, hh.country_id, count(p.id)::int as people from hh
          join persons p on p.household_id = hh.household_id and p.country_id = hh.country_id and not coalesce(p.deceased, false)
          group by grouping sets ((hh.rng, hh.country_id), (hh.rng)))
        select x.rng, x.country_id, x.households, x.organisations, coalesce(ppl.people, 0)::int as people from (
          select rng, country_id, count(distinct household_id)::int as households, count(distinct org)::int as organisations
          from e group by grouping sets ((rng, country_id), (rng))) x
        left join ppl on ppl.rng = x.rng and ppl.country_id is not distinct from x.country_id`.execute(tx);
      const types = await sql<{ rng: Rng; country_id: string | null; type: string; households: number }>`
        with e as (${entries})
        select rng, country_id, aid_type as type, count(distinct household_id)::int as households
        from e group by grouping sets ((rng, country_id, aid_type), (rng, aid_type)) order by households desc, type`.execute(tx);
      const totals = await sql<{ country_id: string | null; year: number; all: number }>`
        select country_id, (count(*) filter (where status in ('active', 'active_imported')))::int as year, (count(*) filter (where status <> 'draft'))::int as all
        from households where country_id = any (${parsed.countryIds}::uuid[]) group by grouping sets ((country_id), ())`.execute(tx);
      const m = await sql<{ country_id: string; open: number; high: number }>`
        select country_id, count(*)::int as open, (count(*) filter (where strength = 'high'))::int as high
        from home_match_reviews where country_id = any (${parsed.countryIds}::uuid[]) and status = 'open' group by country_id`.execute(tx);
      return {
        tags: t.rows, aid: new Map(a.rows.map((x) => [x.country_id, x])), homes: new Map(m.rows.map((x) => [x.country_id, x])),
        ranges: ranges.rows, types: types.rows, totals: totals.rows,
      };
    });
    /** One range of outside aid for a country, or for all the chosen countries (null). */
    const aidRange = (id: string | null, rng: Rng): OutsideAidRange => {
      const r = ranges.find((x) => x.rng === rng && x.country_id === id);
      return {
        households: r?.households ?? 0, organisations: r?.organisations ?? 0, people: r?.people ?? 0,
        totalHouseholds: totals.find((x) => x.country_id === id)?.[rng] ?? 0,
        byType: types.filter((x) => x.rng === rng && x.country_id === id).map((x) => ({ type: x.type, households: x.households })),
      };
    };
    const figures = (id: string): InsightsFigures => ({
      byTag: tags.filter((r) => r.country_id === id).map((r) => ({ key: r.key, name: r.name, people: r.people })),
      outsideAid: { households: aid.get(id)?.households ?? 0, entries: aid.get(id)?.entries ?? 0, year: aidRange(id, 'year'), all: aidRange(id, 'all') },
      possibleSameHome: { open: homes.get(id)?.open ?? 0, high: homes.get(id)?.high ?? 0 },
    });
    const per = parsed.countryIds.map((id) => ({ countryId: id, code: countries.get(id)!.code, name: countries.get(id)!.name, figures: figures(id) }));
    const byTag = new Map<string, { key: string; name: string; people: number }>();
    for (const c of per) for (const r of c.figures.byTag) byTag.set(r.key, { ...r, people: (byTag.get(r.key)?.people ?? 0) + r.people });
    // In tag order (sort_order), whichever country a tag first appeared in.
    const tagOrder = new Map<string, number>();
    for (const r of tags) if (!tagOrder.has(r.key)) tagOrder.set(r.key, r.sort_order);
    const sum = (f: (x: InsightsFigures) => number) => per.reduce((a, c) => a + f(c.figures), 0);
    const combined: InsightsFigures = {
      byTag: [...byTag.values()].sort((a, b) => tagOrder.get(a.key)! - tagOrder.get(b.key)! || a.key.localeCompare(b.key)),
      outsideAid: { households: sum((x) => x.outsideAid.households), entries: sum((x) => x.outsideAid.entries), year: aidRange(null, 'year'), all: aidRange(null, 'all') },
      possibleSameHome: { open: sum((x) => x.possibleSameHome.open), high: sum((x) => x.possibleSameHome.high) },
    };
    return InsightsDashboardSchema.parse({ countries: per, combined });
  }

  /** The two lists with names. Each is read through the owning module and only for the countries where its permission is held. */
  async recent(ctx: RequestCtx, raw: Record<string, unknown>, lang: Lang): Promise<Recent> {
    const ids = parseCountryIds(raw.countryIds);
    if (duplicates(ids)) throw new ReportingError('countries_duplicate', 'The same country was chosen more than once. Choose each country only once.');
    const parsed = DashboardQuerySchema.pick({ countryIds: true }).parse({ countryIds: ids });
    const countries = await this.countryRows(ctx, parsed.countryIds, lang);
    const eventCountries: string[] = [];
    const applicationCountries: string[] = [];
    let firstRefused: string | undefined;
    for (const id of parsed.countryIds) {
      const locked = this.lockedRefusal(ctx, countries, id);
      if (locked) throw locked;
      const inScope = countries.has(id) && ctx.countryIds.includes(id);
      const records = inScope && (await this.perms.can(ctx.userId, id, 'records'));
      const approve = inScope && (await this.perms.can(ctx.userId, id, 'approve_applications'));
      if (records) eventCountries.push(id);
      if (approve) applicationCountries.push(id);
      if (!records && !approve) firstRefused ??= id;
    }
    // a country with neither permission is left out; the call is refused only when no chosen country grants either
    if (eventCountries.length === 0 && applicationCountries.length === 0) throw this.denied('records, approve_applications', countries, firstRefused!);
    const out: Recent = {};
    if (eventCountries.length > 0) out.events = await this.assistance.recent(ctx, eventCountries, RECENT_EVENTS, lang);
    if (applicationCountries.length > 0) {
      out.pendingApplications = (await this.review.listOpenApplications(ctx, applicationCountries, PENDING_APPLICATIONS, lang)).map((a) => ({
        reviewItemId: a.id, name: a.name, source: a.source, people: a.people, ...(a.assignedTo ? { assignedTo: a.assignedTo } : {}), waitingDays: a.waitingDays,
      }));
    }
    return RecentSchema.parse(out);
  }
}
