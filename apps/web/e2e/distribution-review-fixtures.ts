import { financeMe, GZ } from './helpers';
import { H1, household, P1, P2 } from './assistance-fixtures';

/** Fixtures of Task 16: Log assistance "From a distribution" and the Distributions tab of Needs review (Gaza). */
export const D_WAIT = 'd1111111-1111-4111-8111-111111111111';
export const D_WAIT2 = 'd1222222-1111-4111-8111-111111111111';
export const D_GOT = 'd2222222-2222-4222-8222-222222222222';
export const D_CLOSED = 'd3333333-3333-4333-8333-333333333333';
export const D_KID = 'd4444444-4444-4444-8444-444444444444';
export const R_WAIT = 'e1111111-1111-4111-8111-111111111111';

const dist = (o: Record<string, unknown> & { id: string }) => ({
  refCode: 'DST-GZ-0031', title: 'Winter food parcels – Deir al-Balah', status: 'scheduled', lateUntil: null, programId: 'c2222222-2222-4222-8222-222222222222',
  programNameAr: 'دعم الأرامل', programNameEn: 'Widow Support', currency: 'ILS', unit: 'household', fundRule: 'zakat_and_sadaqah',
  recipient: { id: R_WAIT, personId: null, status: 'waiting' },
  items: [{ id: 'i1', kind: 'food_parcel', money: { amount: '165.00', currency: 'ILS' }, item: null, quantity: null }], ...o,
});

/** GET /api/households/:id/distributions as of `today`: two the family is waiting on, one already collected, one closed, one for a child. */
export const householdDistributions = (today: string) => [
  dist({ id: D_WAIT, date: today }),
  dist({
    id: D_WAIT2, refCode: 'DST-GZ-0033', title: 'Cash assistance – Gaza City', date: today, lateUntil: today, recipient: { id: 'e2222222-1111-4111-8111-111111111111', personId: null, status: 'waiting' },
    items: [{ id: 'i2', kind: 'cash', money: { amount: '200.00', currency: 'ILS' }, item: null, quantity: null }, { id: 'i3', kind: 'blankets', money: { amount: '45.00', currency: 'ILS' }, item: null, quantity: 2 }],
  }),
  dist({ id: D_GOT, refCode: 'DST-GZ-0030', title: 'Eid cash', date: today, recipient: { id: 'e3333333-1111-4111-8111-111111111111', personId: null, status: 'collected' } }),
  dist({ id: D_CLOSED, refCode: 'DST-GZ-0029', title: 'Emergency cash – Khan Younis', date: '2026-10-22', status: 'closed' }),
  dist({ id: D_KID, refCode: 'DST-GZ-0032', title: 'Orphan stipends – Deir al-Balah', date: today, unit: 'person', recipient: { id: 'e4444444-1111-4111-8111-111111111111', personId: P2, status: 'waiting' } }),
];

/** Today in the Gaza time zone, as the screen computes it. */
export const gazaToday = (now = new Date()): string => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Gaza', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);

// ---- Needs review, Distributions tab ----
export const MGR_PERMS = ['dashboard', 'beneficiaries', 'records', 'distributions', 'approve_overrides', 'approve_applications'];
export const managerMe = { ...financeMe, id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', name_en: 'Manager', countries: [{ countryId: GZ, code: 'GZ', roles: ['country_manager'], permissions: MGR_PERMS }] };
export const workerMe = { ...financeMe, name_en: 'Case Worker', countries: [{ countryId: GZ, code: 'GZ', roles: ['case_worker'], permissions: ['dashboard', 'beneficiaries', 'records', 'distributions', 'assistance_log'] }] };

export const COL2 = 'f1111111-aaaa-4111-8111-111111111111';
export const REC_OVR = 'f2222222-aaaa-4222-8222-222222222222';
export const DIST_NOSHEET = 'f3333333-aaaa-4333-8333-333333333333';

const head = { headNameAr: 'فاطمة أبو حسن', headNameEn: 'Fatima Abu Hasan' };
export const ITEM_DUP = { kind: 'duplicate', id: COL2, distributionId: D_WAIT, distributionRef: 'DST-GZ-0031', distributionTitle: 'Winter food parcels – Deir al-Balah', householdId: H1, householdRef: 'TP-GZ-00418', ...head, at: '2026-12-12T11:05:00.000Z', reason: 'Scanner was offline; the family said they had not received it' };
export const ITEM_OVR = { kind: 'override', id: REC_OVR, distributionId: D_WAIT, distributionRef: 'DST-GZ-0031', distributionTitle: 'Winter food parcels – Deir al-Balah', householdId: 'a2222222-2222-4222-8222-222222222222', householdRef: 'TP-GZ-00603', headNameAr: 'داليا ناصر', headNameEn: 'Dalia Nasser', at: '2026-12-11T08:00:00.000Z', reason: 'emergency_need' };
export const ITEM_SHEET = { kind: 'missing_sheet', id: DIST_NOSHEET, distributionId: DIST_NOSHEET, distributionRef: 'DST-GZ-0029', distributionTitle: 'Emergency cash – Khan Younis', householdId: null, householdRef: null, headNameAr: null, headNameEn: null, at: '2026-12-09T10:00:00.000Z', reason: null };
export const REVIEW_ITEMS = [ITEM_SHEET, ITEM_OVR, ITEM_DUP];

const handover = (o: Record<string, unknown>) => ({
  deviceTime: '2026-12-12T09:42:00.000Z', late: false, duplicate: false, reversed: false, overrideReason: null, ...o,
});
export const PAIR = {
  distribution: { id: D_WAIT, ref: 'DST-GZ-0031', title: 'Winter food parcels – Deir al-Balah', status: 'scheduled' },
  household: { id: H1, ref: 'TP-GZ-00418', ...head },
  first: handover({
    id: 'f0000000-aaaa-4000-8000-000000000001', receivedAt: '2026-12-12T09:42:00.000Z', station: { id: 's1', name: 'Main table' }, staff: { id: 'u1', name: 'Amal Saleh' },
    collectedBy: { personId: P1, nameAr: 'فاطمة أبو حسن', nameEn: 'Fatima Abu Hasan' },
    items: [{ eventId: 'ev1', type: 'food_parcel', method: 'in_kind', amount: '165.00', currency: 'ILS', fund: 'zakat', status: 'recorded', item: null, quantity: null }],
  }),
  second: handover({
    id: COL2, receivedAt: '2026-12-12T11:05:00.000Z', duplicate: true, overrideReason: 'Scanner was offline; the family said they had not received it', station: { id: 's2', name: 'Second table' }, staff: { id: 'u2', name: 'Karim Adel' },
    collectedBy: { personId: P2, nameAr: 'عمر', nameEn: 'Omar' },
    items: [{ eventId: 'ev2', type: 'food_parcel', method: 'in_kind', amount: '165.00', currency: 'ILS', fund: 'zakat', status: 'recorded', item: null, quantity: null }],
  }),
  decision: null,
};
export { household, H1, P1, P2 };
