import { EG, GZ } from './helpers';

/** Fixed instant of the visual specs' clock; asOf values sit just before it. */
export const AS_OF = '2026-12-12T09:50:00Z';

const bands = { a0_5: 0, a6_12: 0, a13_17: 0, a18_35: 0, a36_59: 0, a60: 0, unknown: 0 };

/** Figures that look like the mockup's: 1,284 adults, 3,417 dependents, 942 events, 46% approved. */
export const figures = (over: { applications?: Record<string, number>; assistance?: Record<string, unknown>; ageUnknown?: number; reach?: Record<string, unknown>; partners?: Array<Record<string, unknown>>; attention?: Record<string, unknown> } = {}) => ({
  calcVersion: 1,
  current: {
    activeFamilies: 1176, activeAdults: 1284, dependents: 3417, ageUnknown: over.ageUnknown ?? 0, applicationsPending: 9,
    attention: {
      openReview: { application: 9, missing_documents: 4, safeguarding_visit: 2, zakat_review: 3 },
      assistanceNeedsReview: 2, duplicates: 1, pendingRateEvents: 3, reversalRequests: 1, distributionsWithoutSheet: 2, messageProblems: 1,
      ...over.attention,
    },
  },
  period: {
    registrations: { newFamilies: 31, newAdults: 38 },
    applications: { received: 62, approved: 46, waitingList: 14, denied: 40, secondsApproved: 46 * 86_400 * 3.4, secondsWaitingList: 14 * 86_400 * 5.1, secondsDenied: 40 * 86_400 * 1.2, ...over.applications },
    assistance: {
      events: 942, reversalEvents: 0, pendingRateEvents: 0, grossUsdMinor: '8642000', reversedUsdMinor: '0', netUsdMinor: '8642000',
      staff: 14, programs: 4, byProgram: [], byCurrency: [], ...over.assistance,
    },
    reach: { directBeneficiaries: 0, householdsServed: 0, householdMembersReached: 0, gender: { female: 0, male: 0, unknown: 0 }, age: bands, ...over.reach },
  },
  allTime: { partners: over.partners ?? [] },
});

const country = (countryId: string, code: string, name: string, currency: string, timeZone: string, from = '2026-12-01', to = '2026-12-12') => ({
  countryId, code, name, currency, timeZone, from, to, asOf: AS_OF, snapshotVersion: '7', figures: figures(),
});

export const EG_ROW = country(EG, 'EG', 'Egypt', 'EGP', 'Africa/Cairo');
export const GZ_ROW = country(GZ, 'GZ', 'Gaza', 'ILS', 'Asia/Gaza');

export const dashboard = (over: { sameRange?: boolean; stale?: boolean; countries?: ReturnType<typeof country>[]; figures?: ReturnType<typeof figures> } = {}) => ({
  countries: over.countries ?? [EG_ROW, GZ_ROW],
  combined: { asOf: AS_OF, sameRange: over.sameRange ?? true, figures: over.figures ?? figures() },
  stale: over.stale ?? false,
});

/** A manager of two countries who holds `dashboard` in both (and nothing that needs the recent rows). */
export const twoCountryMe = {
  id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', email: 'hq@example.org', name_ar: 'مدير', name_en: 'Head Office', locale: 'en', isSystemAdmin: false,
  countries: [
    { countryId: EG, code: 'EG', roles: ['country_manager'], permissions: ['dashboard'] },
    { countryId: GZ, code: 'GZ', roles: ['country_manager'], permissions: ['dashboard'] },
  ],
};

export const oneCountryMe = { ...twoCountryMe, countries: [twoCountryMe.countries[0]!] };

/** The mockup's people served: 4,201 members reached, 52% female. */
export const REACH = {
  directBeneficiaries: 1284, householdsServed: 1176, householdMembersReached: 4201,
  gender: { female: 2185, male: 1891, unknown: 125 },
  age: { a0_5: 410, a6_12: 820, a13_17: 600, a18_35: 1100, a36_59: 900, a60: 300, unknown: 71 },
};
export const PROGRAMS = [
  { programId: 'a0000000-0000-4000-8000-000000000001', nameEn: 'Winter Aid', nameAr: 'مساعدة الشتاء', events: 120, netUsdMinor: '2500000' },
  { programId: 'a0000000-0000-4000-8000-000000000002', nameEn: 'Food Parcels', nameAr: 'طرود غذائية', events: 700, netUsdMinor: '5000000' },
  { programId: 'a0000000-0000-4000-8000-000000000003', nameEn: 'Medical Aid', nameAr: 'مساعدة طبية', events: 122, netUsdMinor: '1142000' },
];
export const PARTNERS = [
  { partnerId: 'b0000000-0000-4000-8000-000000000001', name: 'Masjid Al-Noor', country: 'United States', programs: 2, distributions: 4, families: 234, people: 808, usdMinor: '1248500' },
  { partnerId: 'b0000000-0000-4000-8000-000000000002', name: 'Ummah Community Center', country: 'Canada', programs: 0, distributions: 0, families: 0, people: 0, usdMinor: '0' },
];

/** A user who holds everything the dashboard blocks need, in both countries. */
export const fullMe = {
  ...twoCountryMe,
  countries: [
    { countryId: EG, code: 'EG', roles: ['country_manager'], permissions: ['dashboard', 'records', 'approve_applications', 'partners'] },
    { countryId: GZ, code: 'GZ', roles: ['country_manager'], permissions: ['dashboard', 'records', 'approve_applications', 'partners'] },
  ],
};

export const RECENT = {
  events: [
    { date: '2026-12-11', name: 'Amal Hassan', program: 'Food Parcels', countryCode: 'EG', amount: { amount: '250.00', currency: 'EGP' }, usd: '5.00', by: 'Sara Ali' },
    { date: '2026-12-10', name: 'Omar Khalil', program: 'Winter Aid', countryCode: 'GZ', amount: { amount: '40.00', currency: 'ILS' }, by: 'Sara Ali' },
  ],
  pendingApplications: [
    { reviewItemId: 'c0000000-0000-4000-8000-000000000001', name: 'Fatima Nasser', source: 'staff', people: 5, assignedTo: 'Sara Ali', waitingDays: 8 },
    { reviewItemId: 'c0000000-0000-4000-8000-000000000002', name: 'Yusuf Adel', source: 'import', people: 3, waitingDays: 3 },
  ],
};

/** The same user with `export` in both countries: the Export PDF button shows. */
export const exporterMe = {
  ...twoCountryMe,
  countries: twoCountryMe.countries.map((c) => ({ ...c, permissions: [...c.permissions, 'export'] })),
};

export const EXPORT_ID = 'e0000000-0000-4000-8000-000000000001';
export const exportRow = (status: string, over: Record<string, unknown> = {}) => ({
  id: EXPORT_ID, kind: 'dashboard', status, fileName: 'third-pillar-metrics-2026-12-12.pdf', createdAt: '2026-12-12T09:55:00Z', dataAsOf: AS_OF, ...over,
});
