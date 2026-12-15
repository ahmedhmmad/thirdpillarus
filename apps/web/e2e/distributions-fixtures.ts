import { EG } from './helpers';
import { LOC_A, LOC_B, LOC_C, LOCATIONS } from './partners-fixtures';

export const PROG_ORPHAN = { id: 'c1000000-0000-4000-8000-000000000001', code: 'orphan', nameAr: 'كفالة الأيتام', nameEn: 'Orphan Sponsorship', active: true, countryIds: [EG] };
export const PROG_CASH = { id: 'c1000000-0000-4000-8000-000000000002', code: 'cash', nameAr: 'مساعدة نقدية عامة', nameEn: 'General Cash Assistance', active: true, countryIds: [EG] };
export const PROGRAMS = { items: [PROG_ORPHAN, PROG_CASH], nextCursor: null };

export const manager = {
  id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', email: 'cm@example.org', name_ar: 'مدير', name_en: 'Manager', locale: 'en', isSystemAdmin: false,
  countries: [{ countryId: EG, code: 'EG', roles: ['country_manager'], permissions: ['dashboard', 'distributions', 'locations', 'records', 'approve_overrides'] }],
};

const head = (en: string, ar: string) => ({ nameEn: en, nameAr: ar });
export const HH_ELIGIBLE = { id: 'a2000000-0000-4000-8000-000000000001', refCode: 'TP-EG-00142', head: head('Mona Khalil', 'منى خليل'), familyType: 'single_mother', dependents: 3, programs: [], zakat: 'eligible', status: 'active', approvedAt: '2026-01-01T00:00:00Z' };
export const HH_NOT = { id: 'a2000000-0000-4000-8000-000000000002', refCode: 'TP-EG-00198', head: head('Aisha Farouk', 'عائشة فاروق'), familyType: 'single_mother', dependents: 2, programs: [], zakat: 'not_eligible_nisab', status: 'active', approvedAt: '2026-01-01T00:00:00Z' };
export const HOUSEHOLDS = { items: [HH_ELIGIBLE, HH_NOT], nextCursor: null };

export const NEW_ID = 'd1000000-0000-4000-8000-0000000000aa';
const view = (over: Record<string, unknown> = {}) => ({
  id: NEW_ID, refCode: 'DST-EG-0036', title: 'Orphan stipends – Nasr City', status: 'pending', live: false, date: '2026-12-20', lateUntil: null,
  startTime: null, endTime: null, programId: PROG_ORPHAN.id, programNameAr: PROG_ORPHAN.nameAr, programNameEn: PROG_ORPHAN.nameEn,
  locationId: LOC_A.id, locationName: LOC_A.name, unit: 'household', fundRule: 'zakat_and_sadaqah', fundingSource: 'pool', currency: 'EGP',
  recipientsTotal: 0, recipientsCollected: 0, closedWithoutSheet: false, disclaimerEn: 'Bring your card.', disclaimerAr: 'أحضر بطاقتك.',
  location: { id: LOC_A.id, name: LOC_A.name, address: LOC_A.address, directions: LOC_A.directions, mapUrl: LOC_A.mapUrl },
  items: [{ id: 'i1', kind: 'cash', money: { amount: '50.00', currency: 'EGP' }, item: null, quantity: null }], stations: [], staff: [], funding: [], closedAt: null, allocationRun: 1, createdAt: '2026-12-01T00:00:00Z',
  ...over,
});
export const VIEW_PENDING = view();
export const VIEW_CLOSED = view({ status: 'closed', closedAt: '2026-12-02T00:00:00Z' });

const row = (o: Record<string, unknown> & { id: string }) => ({
  status: 'scheduled', live: false, lateUntil: null, programNameAr: PROG_CASH.nameAr, programNameEn: PROG_CASH.nameEn, locationName: LOC_A.name, unit: 'household',
  recipientsTotal: 0, recipientsCollected: 0, closedWithoutSheet: false, ...o,
});
export const LIST = {
  items: [
    row({ id: 'd2000000-0000-4000-8000-000000000001', refCode: 'DST-EG-0031', title: 'Winter food parcels – Deir al-Balah', date: '2026-12-12', live: true, recipientsTotal: 181, recipientsCollected: 64 }),
    row({ id: 'd2000000-0000-4000-8000-000000000002', refCode: 'DST-EG-0032', title: 'Orphan stipends – Deir al-Balah', date: '2026-12-31', programNameEn: PROG_ORPHAN.nameEn, programNameAr: PROG_ORPHAN.nameAr, unit: 'person', recipientsTotal: 88 }),
    row({ id: 'd2000000-0000-4000-8000-000000000003', refCode: 'DST-EG-0034', title: 'Orphan Sponsorship – January 2027', date: '2027-01-05', status: 'pending', locationName: LOC_B.name }),
    row({ id: 'd2000000-0000-4000-8000-000000000004', refCode: 'DST-EG-0029', title: 'Emergency cash – Khan Younis', date: '2026-10-22', status: 'closed', recipientsTotal: 218, recipientsCollected: 211, closedWithoutSheet: true, locationName: LOC_C.name }),
    row({ id: 'd2000000-0000-4000-8000-000000000005', refCode: 'DST-EG-0027', title: 'Clothing vouchers – Deir al-Balah', date: '2026-10-25', status: 'closed', recipientsTotal: 130, recipientsCollected: 120 }),
  ],
  nextCursor: null,
};

export const STAFF = [{ id: 'f2000000-0000-4000-8000-000000000001', name: 'Amal Saleh' }, { id: 'f2000000-0000-4000-8000-000000000002', name: 'Karim Adel' }];

export const distributionRoutes = {
  'GET /api/distributions/staff': STAFF,
  'GET /api/programs': PROGRAMS,
  'GET /api/locations': LOCATIONS,
  'GET /api/households': HOUSEHOLDS,
  'GET /api/distributions': LIST,
};

// ---- Distribution detail (Distributions.dc.html) ----
export const DET_ID = 'd4000000-0000-4000-8000-000000000001';
export const DET_STATION = 'd5000000-0000-4000-8000-000000000001';
export const P_NOOR_ID = 'b0000000-0000-4000-8000-000000000001';
const person = (n: number) => `a3000000-0000-4000-8000-00000000000${n}`;

export const DET_LIVE = {
  ...VIEW_PENDING, id: DET_ID, refCode: 'DST-EG-0031', title: 'Winter food parcels – Nasr City', status: 'scheduled', live: true, date: '2026-12-12', lateUntil: '2026-12-20',
  startTime: '09:00', endTime: '15:00', recipientsTotal: 4, recipientsCollected: 1, duplicateCount: 1, pendingRateCount: 0, programId: PROG_CASH.id, programNameAr: PROG_CASH.nameAr, programNameEn: PROG_CASH.nameEn,
  items: [{ id: 'i1', kind: 'food_parcel', money: { amount: '45.00', currency: 'EGP' }, item: null, quantity: null }],
  stations: [{ id: DET_STATION, name: 'Main table', position: 1 }],
};
export const DET_CLOSED = { ...DET_LIVE, status: 'closed', live: false, closedAt: '2026-12-14T10:00:00Z', closedWithoutSheet: true, recipientsCollected: 3 };

const rec = (n: number, o: Record<string, unknown>) => ({
  id: `d6000000-0000-4000-8000-00000000000${n}`, householdId: `a2000000-0000-4000-8000-00000000000${n}`, householdRef: `TP-EG-0014${n}`, personId: null, size: 4, status: 'waiting',
  stationId: DET_STATION, stationName: 'Main table', via: 'listed', fund: 'zakat', heldBalance: null, collection: null, deniedReason: null,
  collectors: [{ id: person(n), name: 'Head', role: 'head' }], ...o,
});
export const R1 = rec(1, { name: 'Mona Khalil', collectors: [{ id: person(1), name: 'Mona Khalil', role: 'head' }, { id: person(9), name: 'Khaled Nasser', role: 'spouse' }] });
export const R2 = rec(2, { name: 'Aisha Farouk', fund: 'sadaqah', collectors: [{ id: person(2), name: 'Aisha Farouk', role: 'head' }] });
export const R3 = rec(3, { name: 'Hala Saleh', status: 'collected', collection: { receivedAt: '2026-12-12T09:42:00.000Z', late: false, collectedByName: 'Hala Saleh', eventIds: ['e7000000-0000-4000-8000-000000000001'] }, collectors: [{ id: person(3), name: 'Hala Saleh', role: 'head' }] });
export const R4 = rec(4, { name: 'Dalia Nasser', via: 'override', status: 'denied', deniedReason: 'photo_mismatch', collectors: [{ id: person(4), name: 'Dalia Nasser', role: 'head' }] });
export const DET_RECIPIENTS = { items: [R1, R2, R3, R4], nextCursor: null };

const money = (amount: string) => ({ amount, currency: 'EGP' });
export const DET_FUNDING = {
  funders: [
    { fundingId: 'f9000000-0000-4000-8000-000000000001', partnerId: P_NOOR_ID, name: 'Masjid Al-Noor', budget: money('100.00'), fund: 'sadaqah', covered: money('90.00'), families: 2, unspent: money('10.00') },
    { fundingId: 'f9000000-0000-4000-8000-000000000002', partnerId: null, name: null, budget: null, fund: null, covered: money('90.00'), families: 2, unspent: null },
  ],
  runNo: 1, stored: false,
};
export const DET_PARTNERS = { items: [{ id: P_NOOR_ID, name: 'Masjid Al-Noor', status: 'active', programIds: [PROG_CASH.id] }, { id: 'b0000000-0000-4000-8000-000000000009', name: 'Ummah Community Center', status: 'active', programIds: [PROG_CASH.id] }], nextCursor: null };
export const DET_SHEET = { id: 'e2000000-0000-4000-8000-000000000001', documentId: 'e1000000-0000-4000-8000-000000000009', contentType: 'application/pdf', size: 1000, attachedAt: '2026-12-14T09:00:00Z', attachedBy: { id: 'u1', name: 'Amina R.' }, removedAt: null, removedBy: null };

/** Routes of the detail screen over a mutable state, so a mark or a close changes what the next load returns. */
export function detailRoutes(state: { closed: boolean; recipients: unknown[]; sheets: unknown[]; view?: Record<string, unknown> } = { closed: false, recipients: DET_RECIPIENTS.items, sheets: [] }) {
  return {
    ...distributionRoutes,
    [`GET /api/distributions/${DET_ID}`]: () => ({ ...(state.closed ? DET_CLOSED : DET_LIVE), ...(state.view ?? {}), recipientsCollected: (state.recipients as { status: string }[]).filter((r) => r.status === 'collected').length, closedWithoutSheet: state.closed && state.sheets.length === 0 }),
    [`GET /api/distributions/${DET_ID}/recipients`]: () => ({ items: state.recipients, nextCursor: null }),
    [`GET /api/distributions/${DET_ID}/funding-summary`]: DET_FUNDING,
    [`GET /api/distributions/${DET_ID}/signed-sheets`]: () => state.sheets,
    'GET /api/partners': DET_PARTNERS,
  };
}

// ---- Printing (PrintSheet.dc.html, IDCard.dc.html) ----
export const PRINT_ID = 'd4000000-0000-4000-8000-0000000000f1';
const NAMES = ['فاطمة محمد أبو حسن', 'داليا خالد ناصر', 'نادية أحمد شاهين', 'هدى سامي البرغوثي', 'سمر يوسف القدسي', 'منى إبراهيم 2 الخطيب'];
const printHeader = (unit: 'household' | 'person', n: number) => ({
  ref: 'DST-EG-0031', title: unit === 'person' ? 'صرف كفالات – دير البلح' : 'توزيع الطرود الغذائية الشتوية – دير البلح', programNameAr: 'دعم الأرامل', programNameEn: 'Widows support',
  date: '2026-10-30', startTime: '09:00', endTime: '15:00', locationName: 'المركز المجتمعي', locationAddress: 'بلوك 4، دير البلح', count: { number: n, unit },
});
/** GET /api/distributions/:id/sheet with `n` rows; Arabic names carry Latin digits, as real records do. */
export const printSheet = (n: number, kind: 'general' | 'person' = 'general') => ({
  distribution: printHeader(kind === 'person' ? 'person' : 'household', n), kind,
  rows: Array.from({ length: n }, (_, i) => ({
    n: i + 1, ref: `TP-EG-${String(i + 1).padStart(5, '0')}`, guardianName: kind === 'person' ? NAMES[i % NAMES.length]! : null,
    beneficiaryName: kind === 'person' ? `عمر ${i + 1}` : `${NAMES[i % NAMES.length]!} ${i + 1}`, phone: `+20 100 ${String(1000000 + i).slice(0, 3)} ${String(1000000 + i).slice(3)}`,
  })),
});
