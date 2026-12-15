import { EG, GZ } from './helpers';

/** Fixed instant of the visual specs' clock; asOf values sit just before it. */
export const AS_OF = '2026-12-12T09:50:00Z';

const bands = { a0_5: 0, a6_12: 0, a13_17: 0, a18_35: 0, a36_59: 0, a60: 0, unknown: 0 };

/** Figures that look like the mockup's: 1,284 adults, 3,417 dependents, 942 events, 46% approved. */
export const figures = (over: { applications?: Record<string, number>; assistance?: Record<string, unknown>; ageUnknown?: number } = {}) => ({
  calcVersion: 1,
  current: {
    activeFamilies: 1176, activeAdults: 1284, dependents: 3417, ageUnknown: over.ageUnknown ?? 0, applicationsPending: 9,
    attention: {
      openReview: { application: 9, missing_documents: 4, safeguarding_visit: 2, zakat_review: 3 },
      assistanceNeedsReview: 2, duplicates: 1, pendingRateEvents: 3, reversalRequests: 1, distributionsWithoutSheet: 2,
    },
  },
  period: {
    registrations: { newFamilies: 31, newAdults: 38 },
    applications: { received: 62, approved: 46, waitingList: 14, denied: 40, secondsApproved: 46 * 86_400 * 3.4, secondsWaitingList: 14 * 86_400 * 5.1, secondsDenied: 40 * 86_400 * 1.2, ...over.applications },
    assistance: {
      events: 942, reversalEvents: 0, pendingRateEvents: 0, grossUsdMinor: '8642000', reversedUsdMinor: '0', netUsdMinor: '8642000',
      staff: 14, programs: 4, byProgram: [], byCurrency: [], ...over.assistance,
    },
    reach: { directBeneficiaries: 0, householdsServed: 0, householdMembersReached: 0, gender: { female: 0, male: 0, unknown: 0 }, age: bands },
  },
  allTime: { partners: [] },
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
