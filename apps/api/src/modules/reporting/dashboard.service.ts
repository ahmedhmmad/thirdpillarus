import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import {
  DashboardQuerySchema, DashboardResponseSchema, RecentSchema, SnapshotFiguresSchema, MAX_PERIOD_DAYS,
  combineFigures, periodRange, refinePeriod, stripDistinct, todayIn,
  type DashboardResponse, type Period, type Recent, type SnapshotFigures,
} from '@bms/shared';
import { pgCode } from '../../platform/errors';
import { withTx, type RequestCtx } from '../../platform/tx';
import { ReviewService } from '../families/review.service';
import { PermissionsService } from '../identity/permissions.service';
import { AssistanceService } from '../money/assistance.service';
import { ReportingError } from './reporting.errors';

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
