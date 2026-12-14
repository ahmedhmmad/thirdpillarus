import type { Request } from '@playwright/test';
import { financeMe, GZ } from './helpers';

/** Log assistance fixtures (e2e/log-assistance.spec.ts and the visual spec): Fatima's family in Gaza. */
export const LOGGER = ['dashboard', 'beneficiaries', 'records', 'records_edit', 'intake', 'assistance_log'];
export const logMe = { ...financeMe, name_en: 'Case Worker', countries: [{ countryId: GZ, code: 'GZ', roles: ['case_worker'], permissions: LOGGER }] };

export const H1 = 'a1111111-1111-4111-8111-111111111111';
export const P1 = 'f1111111-1111-4111-8111-111111111111';
export const P2 = 'f2222222-2222-4222-8222-222222222222';
export const ONE_OFF = 'c1111111-1111-4111-8111-111111111111';
export const MONTHLY = 'c2222222-2222-4222-8222-222222222222';
export const OTHER_MONTHLY = 'c3333333-3333-4333-8333-333333333333';

const member = (id: string, over: Record<string, unknown>) => ({
  id, roleInHousehold: 'child', nameAr: null, nameEn: 'Child', dob: '2013-05-05', gender: 'male', maritalStatus: null, idLast4: null, deceased: false,
  relationToHead: null, schooling: null, phones: [], determination: null, wakalahScopes: [], ...over,
});
export const household = {
  id: H1, refCode: 'TP-GZ-00418', status: 'active', familyType: 'single_mother', intakeSource: 'staff', approvedAt: '2026-11-01T00:00:00Z', createdAt: '2026-10-01T00:00:00Z',
  members: [
    member(P1, { roleInHousehold: 'head', nameAr: 'فاطمة أبو حسن', nameEn: 'Fatima Abu Hasan', dob: '1988-01-01', gender: 'female', determination: { status: 'eligible', reason: null, validFrom: '2026-11-01T00:00:00Z', validTo: null, expired: false } }),
    member(P2, { nameAr: 'عمر', nameEn: 'Omar', determination: { status: 'not_eligible_banu_hashim', reason: null, validFrom: '2026-11-01T00:00:00Z', validTo: null, expired: false } }),
  ],
  links: [], notes: [], documents: [],
};
export const programsList = {
  items: [
    { id: ONE_OFF, code: 'general_cash', nameAr: 'مساعدة نقدية عامة · غزة', nameEn: 'General Cash Assistance · Gaza', active: true, oneOff: true, countryIds: [GZ] },
    { id: MONTHLY, code: 'widow', nameAr: 'دعم الأرامل', nameEn: 'Widow Support', active: true, oneOff: false, countryIds: [GZ] },
    { id: OTHER_MONTHLY, code: 'orphan', nameAr: 'كفالة الأيتام', nameEn: 'Orphan Sponsorship', active: true, oneOff: false, countryIds: [GZ] },
  ],
  nextCursor: null,
};
export const money = (over: Record<string, unknown> = {}) => ({
  householdId: H1, enrolledProgramIds: [MONTHLY],
  totals: { usd: '1860.00', byCurrency: [], events: 14, lastEventDate: '2026-11-26', pendingRateCount: 0 },
  held: [], heldUsdApprox: '0.00', year: 2026,
  byProgram: [
    { program: { id: MONTHLY, nameAr: 'دعم الأرامل', nameEn: 'Widow Support' }, usd: '1380.00', events: 10, pendingRateCount: 0 },
    { program: { id: OTHER_MONTHLY, nameAr: 'كفالة الأيتام', nameEn: 'Orphan Sponsorship' }, usd: '480.00', events: 4, pendingRateCount: 0 },
  ],
  recent: [
    { id: 'e1', type: 'monthly_cash', typeOther: null, eventDate: '2026-10-26', amount: '555.00', currency: 'ILS', usdAmount: '150.00', status: 'recorded', program: { id: MONTHLY, nameAr: 'دعم الأرامل', nameEn: 'Widow Support' }, person: { id: P1, nameAr: null, nameEn: 'Fatima' } },
    { id: 'e2', type: 'sponsorship_stipend', typeOther: null, eventDate: '2026-10-20', amount: '355.00', currency: 'ILS', usdAmount: '95.95', status: 'recorded', program: { id: OTHER_MONTHLY, nameAr: 'كفالة الأيتام', nameEn: 'Orphan Sponsorship' }, person: { id: P1, nameAr: null, nameEn: 'Fatima' } },
  ],
  ...over,
});
export const checkFor = (req: Request) => {
  const q = new URL(req.url()).searchParams;
  return { zakat: q.get('personId') === P2 ? 'not_eligible' : 'ok', rate: { usdPerUnit: '0.2702702703', stale: false }, duplicate: null, blocking: [] };
};

const name = (en: string, ar: string | null = null) => ({ nameAr: ar, nameEn: en });
const row = (id: string, over: Record<string, unknown> = {}) => ({
  id, personId: P1, collectedByPersonId: P1, programId: MONTHLY, type: 'monthly_cash', typeOther: null, method: 'cash', item: null, quantity: null,
  amount: '555.00', currency: 'ILS', usdAmount: '150.00', fund: 'sadaqah', fundingSource: 'pool', eventDate: '2026-10-26', status: 'recorded', flags: [],
  reversesEventId: null, journalId: null, createdBy: 'u1', createdAt: '2026-10-26T10:00:00Z', hasJournal: false,
  program: { id: MONTHLY, ...name('Widow Support', 'دعم الأرامل') }, person: { id: P1, ...name('Fatima Abu Hasan', 'فاطمة أبو حسن') },
  collectedBy: { id: P1, ...name('Fatima Abu Hasan', 'فاطمة أبو حسن') }, loggedBy: { id: 'u1', nameAr: null, nameEn: 'Sara' }, ...over,
});
/** GET /api/households/:id/assistance: a reversed event with its reversal row, a pending-rate event and a held-trust one. */
export const history = {
  items: [
    row('e-rev', { eventDate: '2026-11-02', amount: '-555.00', usdAmount: '-150.00', reversesEventId: 'e-old' }),
    row('e-old', { eventDate: '2026-10-26', status: 'reversed' }),
    row('e-ok', { eventDate: '2026-10-20', type: 'food_parcel', amount: '165.00', usdAmount: null, flags: ['pending_rate'] }),
    row('e-held', { eventDate: '2026-10-10', fund: 'zakat', fundingSource: 'held_trust', amount: '100.00', usdAmount: '27.03' }),
  ],
  nextCursor: null,
};

