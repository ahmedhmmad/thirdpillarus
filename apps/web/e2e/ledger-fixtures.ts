import { financeMe, GZ } from './helpers';

/** Wakalah & held zakat fixtures (e2e/ledger.spec.ts and the visual spec): Fatima's wakalah in Gaza, as the mockup shows. */
export const FINANCE_PERMS = ['dashboard', 'rates', 'ledger_record_spend', 'ledger_payout_revoke'];
export const ledgerMe = { ...financeMe, countries: [{ countryId: GZ, code: 'GZ', roles: ['finance'], permissions: FINANCE_PERMS }] };

export const FATIMA = 'f1111111-1111-4111-8111-111111111111';
export const YOUSEF = 'f2222222-2222-4222-8222-222222222222';
export const NOUR = 'f3333333-3333-4333-8333-333333333333';
export const W_FATIMA = 'a1111111-1111-4111-8111-111111111111';
export const PROGRAM = 'c1111111-1111-4111-8111-111111111111';

export const bal = (held: string, over: Record<string, unknown> = {}) => ({ currency: 'USD', held, payoutDue: '0.00', closed: false, ...over });

export const holder = (id: string, over: Record<string, unknown> = {}) => ({
  personId: id, nameAr: null, nameEn: 'Fatima Abu Hasan', householdId: 'b1111111-1111-4111-8111-111111111111', householdRefCode: 'TP-GZ-00418',
  status: 'active', scopes: ['orphan', 'school'], validUntil: '2027-02-14',
  wakalahs: [{ id: W_FATIMA, scopes: ['orphan', 'school'], validFrom: '2026-02-14', validUntil: '2027-02-14', status: 'active', revokedAt: null }],
  held: [bal('324.00')], ...over,
});

/** The Authorizations table of the mockup (Revoked and Missing are rows of persons with a past wakalah or an account). */
export const holders = {
  items: [
    holder(FATIMA),
    holder(YOUSEF, { nameEn: 'Yousef Darwish', nameAr: 'يوسف درويش', householdRefCode: 'TP-WB-00093', scopes: ['rent'], validUntil: '2027-03-01', held: [bal('1200.00')],
      wakalahs: [{ id: 'a2', scopes: ['rent'], validFrom: '2026-03-01', validUntil: '2027-03-01', status: 'active', revokedAt: null }] }),
    holder('f4444444-4444-4444-8444-444444444444', { nameEn: 'Mona Khalil', nameAr: 'منى خليل', householdRefCode: 'TP-EG-00142', scopes: ['orphan'], validUntil: '2026-12-30', held: [bal('240.00')],
      wakalahs: [{ id: 'a3', scopes: ['orphan'], validFrom: '2025-12-30', validUntil: '2026-12-30', status: 'active', revokedAt: null }] }),
    holder(NOUR, { nameEn: 'Nour Saleh', nameAr: 'نور صالح', householdRefCode: 'TP-GZ-00611', status: null, scopes: [], validUntil: null, wakalahs: [], held: [bal('0.00')] }),
    holder('f5555555-5555-4555-8555-555555555555', { nameEn: 'Layla Barakat', nameAr: 'ليلى بركات', householdRefCode: 'TP-WB-00041', status: 'revoked', validUntil: '2026-03-02',
      wakalahs: [{ id: 'a5', scopes: ['orphan'], validFrom: '2025-03-02', validUntil: '2026-03-02', status: 'revoked', revokedAt: '2026-03-02T10:00:00Z' }], held: [bal('0.00', { closed: true })] }),
  ],
  nextCursor: null,
};
export const counters = {
  activeWakalahs: 312, expiringIn30Days: 18, missingNeeded: 27, held: [{ currency: 'USD', amount: '41280.00' }], heldUsdApprox: '41280.00', computedAt: '2026-12-12T09:58:00Z',
};

const entry = (id: string, kind: string, over: Record<string, unknown>) => ({
  entryId: id, journalId: `j-${id}`, kind, createdAt: '2026-09-01T10:00:00Z', createdBy: 'u1', account: 'held', currency: 'USD', amount: '0.00',
  heldBalance: '0.00', payoutDueBalance: '0.00', eventId: null, reversesJournalId: null, donorRef: null, sourceRef: null, scope: null, memo: null, ...over,
});
/** The mockup's four entries: a receipt, two stipends and school supplies; the balance runs 576 → 324. */
export const journal = {
  items: [
    entry('e1', 'receipt', { createdAt: '2026-09-01T10:00:00Z', amount: '576.00', heldBalance: '576.00', donorRef: 'ZK-2609', scope: 'orphan', memo: { receivedOn: '2026-09-01', note: 'Sponsorship for Omar and Maryam, 6 months' } }),
    entry('e2', 'spend', { createdAt: '2026-09-05T10:00:00Z', amount: '-60.00', heldBalance: '516.00', scope: 'school', eventId: 'ev1' }),
    entry('e3', 'spend', { createdAt: '2026-09-20T10:00:00Z', amount: '-96.00', heldBalance: '420.00', scope: 'orphan', eventId: 'ev2' }),
    entry('e4', 'spend', { createdAt: '2026-10-20T10:00:00Z', amount: '-96.00', heldBalance: '324.00', scope: 'orphan', eventId: 'ev3' }),
  ],
  nextCursor: null,
};
export const programs = {
  items: [{ id: PROGRAM, code: 'orphan', nameAr: 'كفالة الأيتام', nameEn: 'Orphan Sponsorship', active: true, oneOff: false, countryIds: [GZ] }],
  nextCursor: null,
};
