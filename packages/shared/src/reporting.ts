import { AGE_BANDS, CALC_VERSION, type DashboardFigures, type ExportKind, type Period, type SnapshotFigures } from './schemas/reporting';
import { isValidTimeZone } from './tz';

export { isValidTimeZone };

const DAY_MS = 86_400_000;
const pad = (n: number) => String(n).padStart(2, '0');
const parse = (iso: string) => new Date(`${iso}T00:00:00Z`);
const fmt = (d: Date) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;

/** The date range of a period, given today's date in the country's own time zone (YYYY-MM-DD). */
export function periodRange(period: Period, today: string): { from: string; to: string } {
  const d = parse(today);
  switch (period.kind) {
    case 'month': return { from: `${today.slice(0, 7)}-01`, to: today };
    case 'd30': return { from: fmt(new Date(d.getTime() - 29 * DAY_MS)), to: today };
    case 'quarter': return { from: `${d.getUTCFullYear()}-${pad(Math.floor(d.getUTCMonth() / 3) * 3 + 1)}-01`, to: today };
    case 'year': return { from: `${d.getUTCFullYear()}-01-01`, to: today };
    case 'custom': return { from: period.from, to: period.to };
  }
}

/** The calendar date (YYYY-MM-DD) at instant `now` in the IANA zone `timeZone`. */
export function todayIn(timeZone: string, now: Date): string {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)!.value;
  return `${get('year')}-${get('month')}-${get('day')}`;
}

/** Average days from seconds summed over n items, rounded to 0.1; null when n is 0. */
export function averageDays(seconds: number, n: number): number | null {
  if (n <= 0) return null;
  return Math.round((seconds / 86_400 / n) * 10) / 10;
}

export function safeFileName(s: string): string {
  const clean = s.replace(/[^A-Za-z0-9._-]/g, '-');
  if (clean.length <= 100) return clean;
  const ext = /\.[A-Za-z0-9]{1,8}$/.exec(clean)?.[0] ?? '';
  return clean.slice(0, 100 - ext.length) + ext;
}

/** The PDF file name of an export: the mockup's `Third-Pillar-metrics-...` names, or `statement-<ref>.pdf`. */
export function exportFileName(kind: ExportKind, params: { period?: Period; ref?: string }, today: string): string {
  if (kind === 'statement') return safeFileName(`statement-${params.ref ?? 'family'}.pdf`);
  const p = params.period ?? { kind: 'month' as const };
  const d = parse(today);
  const y = d.getUTCFullYear();
  let tail: string;
  switch (p.kind) {
    case 'month': tail = `${MONTHS[d.getUTCMonth()]}-${y}`; break;
    case 'd30': tail = 'last-30-days'; break;
    case 'quarter': tail = `Q${Math.floor(d.getUTCMonth() / 3) + 1}-${y}`; break;
    case 'year': tail = String(y); break;
    case 'custom': tail = `${p.from}-to-${p.to}`; break;
  }
  return safeFileName(`Third-Pillar-metrics-${tail}.pdf`);
}

/** All-zero figures (a country with no data; the empty combination). */
export function zeroFigures(): SnapshotFigures {
  return {
    calcVersion: CALC_VERSION,
    current: {
      activeFamilies: 0, activeAdults: 0, dependents: 0, ageUnknown: 0, applicationsPending: 0,
      attention: {
        openReview: { application: 0, missing_documents: 0, safeguarding_visit: 0, zakat_review: 0 },
        assistanceNeedsReview: 0, duplicates: 0, pendingRateEvents: 0, reversalRequests: 0, distributionsWithoutSheet: 0, messageProblems: 0,
      },
    },
    period: {
      registrations: { newFamilies: 0, newAdults: 0 },
      applications: { received: 0, approved: 0, waitingList: 0, denied: 0, secondsApproved: 0, secondsWaitingList: 0, secondsDenied: 0 },
      assistance: {
        events: 0, reversalEvents: 0, pendingRateEvents: 0, grossUsdMinor: '0', reversedUsdMinor: '0', netUsdMinor: '0',
        staff: 0, programs: 0, byProgram: [], byCurrency: [],
      },
      reach: {
        directBeneficiaries: 0, householdsServed: 0, householdMembersReached: 0,
        gender: { female: 0, male: 0, unknown: 0 },
        age: Object.fromEntries(AGE_BANDS.map((b) => [b, 0])) as SnapshotFigures['period']['reach']['age'],
      },
    },
    allTime: { partners: [] },
    distinct: { staffIds: [], programIds: [], partnerProgramIds: {} },
  };
}

const big = (s: string) => BigInt(s);
const addMinor = (a: string, b: string) => (big(a) + big(b)).toString();

/**
 * Combines per-country figures into one set. Counts add up; money adds as BigInt over minor-unit strings.
 * Staff, programs and partner programs are counted from the union of the internal id sets, so one person or program
 * working in two countries counts once. Figures of different calcVersions are never mixed.
 */
export function combineFigures(list: SnapshotFigures[]): SnapshotFigures {
  const out = zeroFigures();
  if (list.length === 0) return out;
  const version = list[0]!.calcVersion;
  if (list.some((f) => f.calcVersion !== version)) throw new Error('Cannot combine figures of different calcVersions');
  out.calcVersion = version;

  const staff = new Set<string>();
  const programs = new Set<string>();
  const partnerPrograms = new Map<string, Set<string>>();
  const byProgram = new Map<string, DashboardFigures['period']['assistance']['byProgram'][number]>();
  const byCurrency = new Map<string, DashboardFigures['period']['assistance']['byCurrency'][number]>();
  const partners = new Map<string, DashboardFigures['allTime']['partners'][number]>();

  for (const f of list) {
    const c = out.current; const fc = f.current;
    c.activeFamilies += fc.activeFamilies; c.activeAdults += fc.activeAdults; c.dependents += fc.dependents;
    c.ageUnknown += fc.ageUnknown; c.applicationsPending += fc.applicationsPending;
    for (const k of ['application', 'missing_documents', 'safeguarding_visit', 'zakat_review'] as const) c.attention.openReview[k] += fc.attention.openReview[k];
    for (const k of ['assistanceNeedsReview', 'duplicates', 'pendingRateEvents', 'reversalRequests', 'distributionsWithoutSheet', 'messageProblems'] as const) c.attention[k] += fc.attention[k];

    const p = out.period; const fp = f.period;
    p.registrations.newFamilies += fp.registrations.newFamilies; p.registrations.newAdults += fp.registrations.newAdults;
    for (const k of ['received', 'approved', 'waitingList', 'denied', 'secondsApproved', 'secondsWaitingList', 'secondsDenied'] as const) p.applications[k] += fp.applications[k];
    const a = p.assistance; const fa = fp.assistance;
    a.events += fa.events; a.reversalEvents += fa.reversalEvents; a.pendingRateEvents += fa.pendingRateEvents;
    a.grossUsdMinor = addMinor(a.grossUsdMinor, fa.grossUsdMinor);
    a.reversedUsdMinor = addMinor(a.reversedUsdMinor, fa.reversedUsdMinor);
    a.netUsdMinor = addMinor(a.netUsdMinor, fa.netUsdMinor);
    for (const r of fa.byProgram) {
      const cur = byProgram.get(r.programId);
      byProgram.set(r.programId, cur ? { ...cur, events: cur.events + r.events, netUsdMinor: addMinor(cur.netUsdMinor, r.netUsdMinor) } : { ...r });
    }
    for (const r of fa.byCurrency) {
      const cur = byCurrency.get(r.currency);
      byCurrency.set(r.currency, cur
        ? { currency: r.currency, grossMinor: addMinor(cur.grossMinor, r.grossMinor), reversedMinor: addMinor(cur.reversedMinor, r.reversedMinor), netMinor: addMinor(cur.netMinor, r.netMinor) }
        : { ...r });
    }
    const r = p.reach; const fr = fp.reach;
    r.directBeneficiaries += fr.directBeneficiaries; r.householdsServed += fr.householdsServed; r.householdMembersReached += fr.householdMembersReached;
    for (const k of ['female', 'male', 'unknown'] as const) r.gender[k] += fr.gender[k];
    for (const k of AGE_BANDS) r.age[k] += fr.age[k];

    for (const row of f.allTime.partners) {
      const cur = partners.get(row.partnerId);
      partners.set(row.partnerId, cur
        ? {
          ...cur, distributions: cur.distributions + row.distributions, families: cur.families + row.families, people: cur.people + row.people,
          usdMinor: addMinor(cur.usdMinor, row.usdMinor),
        }
        : { ...row });
    }

    for (const id of f.distinct.staffIds) staff.add(id);
    for (const id of f.distinct.programIds) programs.add(id);
    for (const [pid, ids] of Object.entries(f.distinct.partnerProgramIds)) {
      const set = partnerPrograms.get(pid) ?? new Set<string>();
      for (const id of ids) set.add(id);
      partnerPrograms.set(pid, set);
    }
  }

  out.period.assistance.staff = staff.size;
  out.period.assistance.programs = programs.size;
  out.period.assistance.byProgram = [...byProgram.values()];
  out.period.assistance.byCurrency = [...byCurrency.values()];
  out.allTime.partners = [...partners.values()].map((row) => ({ ...row, programs: partnerPrograms.get(row.partnerId)?.size ?? row.programs }));
  out.distinct = {
    staffIds: [...staff], programIds: [...programs],
    partnerProgramIds: Object.fromEntries([...partnerPrograms].map(([k, v]) => [k, [...v]])),
  };
  return out;
}

/** Removes the internal id sets before figures leave the server. */
export function stripDistinct(f: SnapshotFigures): DashboardFigures {
  const rest: Partial<SnapshotFigures> = { ...f };
  delete rest.distinct;
  return rest as DashboardFigures;
}
