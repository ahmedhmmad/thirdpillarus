import { stripDistinct, zeroFigures, type DashboardFigures, type ExportData } from '@bms/shared';

/** Synthetic export data for tests and the in-image check. Contains no real person: program and country names only. */
export type DashboardExportData = Extract<ExportData, { kind: 'dashboard' }>;
export type StatementExportData = Extract<ExportData, { kind: 'statement' }>;

export const uuid = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

export const LONG_NAME_EN = 'Emergency winter assistance for displaced families'.padEnd(60, 'x').slice(0, 60);
export const LONG_NAME_AR = ('برنامج' + 'ا'.repeat(54)).slice(0, 60);

export interface DashboardOpts {
  lang?: 'en' | 'ar';
  programs?: number;
  sameRange?: boolean;
  zero?: boolean;
  reversals?: boolean;
  pending?: number;
  sections?: DashboardExportData['sections'];
  asOf?: string;
  displayTimeZone?: string;
  firstProgramName?: string;
}

export function figuresFixture(o: DashboardOpts = {}): DashboardFigures {
  const f = stripDistinct(zeroFigures());
  if (o.zero) return f;
  const n = o.programs ?? 3;
  const byProgram = Array.from({ length: n }, (_, i) => ({
    programId: uuid(100 + i),
    nameEn: i === 0 ? (o.firstProgramName ?? LONG_NAME_EN) : `Food parcels, round ${i + 1}`,
    nameAr: i === 0 ? (o.firstProgramName ?? LONG_NAME_AR) : `سلال غذائية، الدفعة ${i + 1}`,
    events: Math.max(1, 90 - i * 3),
    netUsdMinor: String((n - i) * 1_234_567 + 5),
  }));
  f.current.activeFamilies = 412;
  f.current.activeAdults = 988;
  f.current.dependents = 1204;
  f.current.ageUnknown = 17;
  f.current.applicationsPending = 9;
  f.current.attention.pendingRateEvents = 4;
  f.period.registrations = { newFamilies: 23, newAdults: 51 };
  f.period.applications = { received: 40, approved: 25, waitingList: 6, denied: 3, secondsApproved: 25 * 86_400 * 4.5, secondsWaitingList: 6 * 86_400 * 9, secondsDenied: 0 };
  const events = byProgram.reduce((a, p) => a + p.events, 0);
  f.period.assistance = {
    events, reversalEvents: o.reversals ? 2 : 0, pendingRateEvents: o.pending ?? 3,
    grossUsdMinor: '8642000', reversedUsdMinor: o.reversals ? '120050' : '0', netUsdMinor: o.reversals ? '8521950' : '8642000',
    staff: 6, programs: n, byProgram,
    byCurrency: [
      { currency: 'EGP', grossMinor: '90000000', reversedMinor: '0', netMinor: '90000000' },
      o.reversals ? { currency: 'JOD', grossMinor: '1500123', reversedMinor: '25000', netMinor: '1475123' } : { currency: 'JOD', grossMinor: '1500123', reversedMinor: '0', netMinor: '1500123' },
    ],
  };
  f.period.reach = {
    directBeneficiaries: 310, householdsServed: 205, householdMembersReached: 902,
    gender: { female: 480, male: 400, unknown: 22 },
    age: { a0_5: 90, a6_12: 160, a13_17: 120, a18_35: 250, a36_59: 190, a60: 70, unknown: 22 },
  };
  return f;
}

export function dashboardData(o: DashboardOpts = {}): DashboardExportData {
  const figures = figuresFixture(o);
  const same = o.sameRange ?? true;
  return {
    schemaVersion: 1, kind: 'dashboard', calcVersion: 1, lang: o.lang ?? 'en', displayTimeZone: o.displayTimeZone ?? 'Africa/Cairo',
    sections: o.sections ?? ['key_figures', 'applications', 'people_served', 'assistance'],
    asOf: o.asOf ?? '2026-12-10T22:30:00.000Z', sameRange: same,
    countries: [
      { countryId: uuid(1), code: 'EG', name: o.lang === 'ar' ? 'مصر' : 'Egypt', from: '2026-12-01', to: '2026-12-10', asOf: '2026-12-10T22:30:00.000Z', figures },
      { countryId: uuid(2), code: 'JO', name: o.lang === 'ar' ? 'الأردن' : 'Jordan', from: same ? '2026-12-01' : '2026-12-01', to: same ? '2026-12-10' : '2026-12-09', asOf: '2026-12-10T22:30:00.000Z', figures: stripDistinct(zeroFigures()) },
    ],
    combined: figures,
  };
}

export function statementData(o: { lang?: 'en' | 'ar'; rows?: number } = {}): StatementExportData {
  const lang = o.lang ?? 'en';
  return {
    schemaVersion: 1, kind: 'statement', lang, displayTimeZone: 'Africa/Cairo', familyRef: 'TP-EG-0042', personName: 'Test Person <b>One</b>',
    asOf: '2026-12-10T22:30:00.000Z',
    columns: lang === 'ar' ? ['التاريخ', 'البرنامج', 'المبلغ', 'العملة'] : ['Date', 'Program', 'Amount', 'Currency'],
    rows: Array.from({ length: o.rows ?? 3 }, (_, i) => [`2026-11-${String(i + 1).padStart(2, '0')}`, `Program ${i + 1} </td><script>alert(1)</script>`, `${(i + 1) * 100}.00`, 'EGP']),
  };
}
