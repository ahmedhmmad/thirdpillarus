import { describe, expect, it } from 'vitest';
import { ApiError } from '../../api/client';
import { createI18n } from '../../i18n';
import {
  amountProblem, convertPayload, holderStatus, ledgerCountries, ledgerErrorText, ledgerRows, openBalances, otherLiveWakalahs,
  receiptPayload, spendPayload, validateConvert, validateReceipt, validateSpend,
  type Holder, type JournalEntry, type SpendForm,
} from './ledger-model';

const en = createI18n('en');
const ar = createI18n('ar');
const tEn = (k: string) => en.t(k);

describe('holderStatus', () => {
  it('maps the API statuses to the mockup chips, and active within 30 days to "expires soon"', () => {
    expect(holderStatus({ status: 'active', validUntil: '2027-02-14' }, '2026-12-14')).toEqual({ key: 'active', tone: 'solid' });
    expect(holderStatus({ status: 'active', validUntil: null }, '2026-12-14')).toEqual({ key: 'active', tone: 'solid' });
    expect(holderStatus({ status: 'active', validUntil: '2027-01-13' }, '2026-12-14')).toEqual({ key: 'expiresSoon', tone: 'warn' });
    expect(holderStatus({ status: 'active', validUntil: '2027-01-14' }, '2026-12-14').key).toBe('active');
    expect(holderStatus({ status: null, validUntil: null }, '2026-12-14')).toEqual({ key: 'missing', tone: 'danger' });
    expect(holderStatus({ status: 'revoked', validUntil: null }, '2026-12-14').key).toBe('revoked');
    expect(holderStatus({ status: 'future', validUntil: null }, '2026-12-14').key).toBe('future');
  });
});

const entry = (over: Partial<JournalEntry>): JournalEntry => ({
  entryId: 'e1', journalId: 'j1', kind: 'receipt', createdAt: '2026-09-01T10:00:00Z', account: 'held', currency: 'USD', amount: '576.00',
  heldBalance: '576.00', payoutDueBalance: '0.00', eventId: null, donorRef: 'D-2214', sourceRef: null, scope: 'orphan', memo: { receivedOn: '2026-09-01' }, ...over,
});

describe('ledgerRows', () => {
  it('puts money in under Received, money out under Spent, with the running balance and notes', () => {
    const rows = ledgerRows([
      entry({}),
      entry({ entryId: 'e2', kind: 'spend', amount: '-60.00', heldBalance: '516.00', donorRef: null, scope: 'school', memo: null, eventId: 'ev' }),
      entry({ entryId: 'e3', kind: 'payout', amount: '-516.00', heldBalance: '0.00', donorRef: null, scope: null, memo: { reason: 'Left the program', method: 'cash', reference: 'PAY-1' } }),
    ], 'Asia/Gaza', 'en');
    expect(rows[0]).toMatchObject({ date: '01 Sep 2026', received: { amount: '576.00', currency: 'USD' }, spent: null, balance: { amount: '576.00' }, scope: 'orphan' });
    expect(rows[0]!.notes).toEqual([{ key: 'ledger.note.donor', vars: { ref: 'D-2214' } }]);
    expect(rows[1]).toMatchObject({ received: null, spent: { amount: '60.00', currency: 'USD' }, balance: { amount: '516.00' } });
    expect(rows[2]!.spent).toEqual({ amount: '516.00', currency: 'USD' });
    expect(rows[2]!.notes.map((n) => n.key)).toEqual(['ledger.note.method', 'ledger.note.reference', 'ledger.note.reason']);
  });

  it('shows a payout-due entry against the payout-due balance and a held entry with its payout-due note', () => {
    const rows = ledgerRows([
      entry({ kind: 'reversal', account: 'payout_due', amount: '60.00', heldBalance: '0.00', payoutDueBalance: '60.00', donorRef: null, memo: null }),
      entry({ entryId: 'e9', kind: 'receipt', amount: '5.00', heldBalance: '5.00', payoutDueBalance: '60.00', memo: null }),
    ], 'UTC', 'en');
    expect(rows[0]).toMatchObject({ account: 'payout_due', balance: { amount: '60.00' }, due: null });
    expect(rows[1]!.due).toEqual({ amount: '60.00', currency: 'USD' });
  });

  it('formats the posting day in the country zone, not UTC', () => {
    // 22:30 UTC on 1 Sep is already 2 Sep in Gaza (UTC+3 in summer).
    const r = ledgerRows([entry({ memo: null, createdAt: '2026-09-01T22:30:00Z' })], 'Asia/Gaza', 'en');
    expect(r[0]!.date).toBe('02 Sep 2026');
  });
});

describe('forms', () => {
  it('validates a receipt: donor code only, no future date, amount with the currency digits', () => {
    const ok = { amount: '576.00', currency: 'ILS' as const, donorRef: ' d-2214 ', receivedOn: '2026-12-01', scope: 'orphan' as const, note: '' };
    expect(validateReceipt(ok, '2026-12-14')).toEqual({});
    expect(receiptPayload('p1', ok)).toEqual({ personId: 'p1', money: { amount: '576.00', currency: 'ILS' }, donorRef: 'D-2214', receivedOn: '2026-12-01', scope: 'orphan' });
    expect(validateReceipt({ ...ok, donorRef: 'Ahmad Ali' }, '2026-12-14').donorRef!.key).toBe('ledger.err.field.donorRef');
    expect(validateReceipt({ ...ok, receivedOn: '2026-12-15' }, '2026-12-14').receivedOn!.key).toBe('ledger.err.futureDate');
    expect(validateReceipt({ ...ok, amount: '1.234' }, '2026-12-14').amount!.key).toBe('assistance.err.amountDecimals');
    expect(validateReceipt({ ...ok, amount: '' , scope: ''}, '2026-12-14')).toMatchObject({ amount: { key: 'assistance.err.required' }, scope: { key: 'assistance.err.required' } });
  });

  it('allows three decimals for JOD, normalizes Arabic digits, and refuses zero', () => {
    expect(amountProblem('1.234', 'JOD')).toBeNull();
    expect(amountProblem('٥٠٫٢٥', 'USD')).toBeNull();
    expect(amountProblem('0', 'USD')!.key).toBe('assistance.err.amountPositive');
    expect(amountProblem('abc', 'USD')!.key).toBe('assistance.err.amountInvalid');
  });

  it('a conversion needs a different target currency and a reason', () => {
    const f = { amount: '100', from: 'ILS' as const, to: 'ILS' as const, reason: '' };
    expect(validateConvert(f)).toMatchObject({ to: { key: 'ledger.err.sameCurrency' }, reason: { key: 'assistance.err.required' } });
    expect(convertPayload('p1', { ...f, to: 'USD', reason: ' Rent in dollars ' })).toEqual({ personId: 'p1', from: { amount: '100', currency: 'ILS' }, toCurrency: 'USD', reason: 'Rent in dollars' });
  });

  it('a spend is a held-trust zakat event received by the person herself', () => {
    const f: SpendForm = { programId: 'pr', type: 'education', typeOther: '', method: 'cash', item: '', quantity: '', amount: '60', currency: 'USD', eventDate: '2026-12-01', reference: 'SUP-1182', notes: '', duplicateReason: '' };
    expect(validateSpend(f, '2026-12-14')).toEqual({});
    expect(spendPayload('p1', f)).toEqual({
      personId: 'p1', collectedByPersonId: 'p1', programId: 'pr', type: 'education', method: 'cash', money: { amount: '60', currency: 'USD' },
      fund: 'zakat', fundingSource: 'held_trust', eventDate: '2026-12-01', reference: 'SUP-1182',
    });
    expect(validateSpend({ ...f, type: 'other', method: 'in_kind' }, '2026-12-14')).toMatchObject({ typeOther: {}, item: {}, quantity: {} });
    expect(spendPayload('p1', { ...f, method: 'in_kind', item: 'Books', quantity: '٣' })).toMatchObject({ item: 'Books', quantity: 3 });
  });
});

const holder = (over: Partial<Holder>): Holder => ({
  personId: 'p1', nameAr: null, nameEn: 'Fatima', householdId: 'h', householdRefCode: null, status: 'active', scopes: [], validUntil: null, wakalahs: [], held: [], ...over,
});

describe('helpers', () => {
  it('knows when another wakalah stays live (not revoked, no end or ending today or later)', () => {
    const h = holder({ wakalahs: [
      { id: 'a', scopes: ['orphan'], validFrom: '2026-01-01', validUntil: null, revokedAt: null, status: 'active' },
      { id: 'b', scopes: ['rent'], validFrom: '2026-01-01', validUntil: '2026-12-14', revokedAt: null, status: 'active' },
      { id: 'c', scopes: ['rent'], validFrom: '2026-01-01', validUntil: '2026-12-01', revokedAt: null, status: 'expired' },
      { id: 'd', scopes: ['rent'], validFrom: '2027-01-01', validUntil: null, revokedAt: null, status: 'future' },
    ] });
    expect(otherLiveWakalahs(h, 'a', '2026-12-14')).toBe(true);
    expect(otherLiveWakalahs(holder({ wakalahs: [h.wakalahs[0]!, h.wakalahs[2]!] }), 'a', '2026-12-14')).toBe(false);
    expect(otherLiveWakalahs(holder({ wakalahs: [h.wakalahs[0]!, h.wakalahs[3]!] }), 'a', '2026-12-14')).toBe(true);
    expect(otherLiveWakalahs(holder({ wakalahs: [h.wakalahs[0]!, { ...h.wakalahs[0]!, id: 'x', status: 'revoked' }] }), 'a', '2026-12-14')).toBe(false);
  });

  it('lists only balances above zero, and countries holding a ledger permission', () => {
    expect(openBalances([{ currency: 'ILS', held: '10.00', payoutDue: '0.00', closed: false }, { currency: 'USD', held: '0.00', payoutDue: '0.00', closed: true }]).map((b) => b.currency)).toEqual(['ILS']);
    expect(ledgerCountries([{ permissions: ['records'] }, { permissions: ['ledger_payout_revoke'] }])).toHaveLength(1);
  });
});

describe('ledgerErrorText: every refusal says why and what is needed, in en and ar, never a raw code', () => {
  const codes: Array<[number, string, object]> = [
    [422, 'future_date', {}], [422, 'same_currency', {}], [422, 'no_rate', {}], [422, 'conversion_too_small', {}], [409, 'insufficient_balance', {}],
    [409, 'account_closed', {}], [409, 'nothing_due', { currency: 'ILS' }], [404, 'wakalah_not_found', {}], [409, 'wakalah_revoked', { revokedAt: '2026-12-05T10:00:00Z' }],
    [409, 'held_balance', {}], [404, 'person_not_found', {}], [422, 'idempotency_key_reused', {}], [400, 'idempotency_key_required', {}],
    [422, 'not_eligible', {}], [422, 'wakalah_scope', {}], [422, 'no_wakalah', {}], [422, 'not_enrolled', {}], [422, 'program_country', {}], [422, 'person_household', {}],
    [403, 'forbidden_fund', {}], [409, 'possible_duplicate', { previous: { eventDate: '2026-11-30', amount: '165.00', currency: 'ILS' } }],
    [422, 'validation_failed', { issues: [{ code: 'invalid_cursor' }] }], [422, 'validation_failed', { issues: [{ code: 'custom' }] }],
    [409, 'held_handovers_waiting', { params: { count: 3 } }],
    [403, 'forbidden', {}], [404, 'not_found', {}], [500, 'internal_error', {}],
  ];
  it('has an en and an ar text for every code and action, with no unfilled placeholder', () => {
    for (const action of ['receipt', 'opening', 'convert', 'spend', 'revoke', 'payout', 'load'] as const) {
      for (const [status, error, extra] of codes) {
        const e = new ApiError(status, { error, message: 'English for logs', ...extra });
        for (const [i18n, lang] of [[en, 'en'], [ar, 'ar']] as const) {
          const r = ledgerErrorText(e, action, lang, (k) => i18n.t(k), { from: 'ILS', to: 'USD', date: '2026-12-01' });
          const text = i18n.t(r.key, r.vars);
          expect(text, `${lang} ${action} ${error}`).not.toBe(r.key);
          expect(text).not.toMatch(/\{|\}|undefined/);
          expect(text).not.toContain(error === 'internal_error' ? 'internal_error' : `${error}`);
          expect(text).not.toBe('English for logs');
        }
      }
    }
  });

  it('names the currencies of a failed conversion and the date of a refused spend', () => {
    const t = (e: ApiError, action: 'convert' | 'spend') => { const r = ledgerErrorText(e, action, 'en', tEn, { from: 'ILS', to: 'JOD', date: '2026-12-01' }); return en.t(r.key, r.vars); };
    expect(t(new ApiError(422, { error: 'no_rate' }), 'convert')).toBe('There is no confirmed rate for ILS or JOD on or before today, so the conversion cannot be priced. Enter and confirm the missing rate under Rates, then try again.');
    expect(t(new ApiError(422, { error: 'no_wakalah' }), 'spend')).toMatch(/^No wakalah was in force for this person on 01 Dec 2026/);
    expect(t(new ApiError(409, { error: 'insufficient_balance' }), 'convert')).toMatch(/^The held balance in ILS is smaller/);
  });

  it('a receipt with no wakalah uses the reason-specific text, and a request that never arrived says to press again', () => {
    const e = new ApiError(422, { error: 'no_wakalah', reason: 'scope_not_covered', scope: 'rent', date: '2026-12-01' });
    const r = ledgerErrorText(e, 'receipt', 'en', tEn);
    expect(en.t(r.key, r.vars)).toMatch(/does not cover Rent and housing/);
    const n = ledgerErrorText(new TypeError('fetch failed'), 'receipt', 'en', tEn);
    expect(en.t(n.key, n.vars)).toMatch(/press the button again; it will not be saved twice/);
    const l = ledgerErrorText(new TypeError('fetch failed'), 'load', 'en', tEn);
    expect(en.t(l.key, l.vars)).toMatch(/reload the page/);
  });

  it('a payout refused because handovers wait says how many, who decides them and where', () => {
    const t = (i18n: typeof en, lang: 'en' | 'ar', action: 'revoke' | 'payout', body: object) => {
      const r = ledgerErrorText(new ApiError(409, { error: 'held_handovers_waiting', message: 'English for logs', ...body }), action, lang, (k) => i18n.t(k));
      return i18n.t(r.key, r.vars);
    };
    for (const body of [{ params: { count: 3 } }, { count: 3 }]) {
      const text = t(en, 'en', 'revoke', body);
      expect(text).toMatch(/^3 handovers paid from this person's held zakat still wait for a decision/);
      expect(text).toMatch(/Country Manager/);
      expect(text).toMatch(/Finance/);
      expect(text).toMatch(/Needs review/);
      expect(text).toMatch(/wakalah was not revoked/);
      const arabic = t(ar, 'ar', 'revoke', body);
      expect(arabic).toMatch(/3 عمليات تسليم/);
      expect(arabic).toMatch(/مدير الدولة/);
      expect(arabic).toMatch(/المالية/);
    }
    expect(t(en, 'en', 'payout', { params: { count: 1 } })).toMatch(/^1 handover paid from this person's held zakat still waits for a decision, so nothing was paid out/);
    // a spend or a conversion that the waiting handovers leave no money for
    const spend = ledgerErrorText(new ApiError(409, { error: 'held_handovers_waiting', params: { count: 2 } }), 'spend', 'en', tEn);
    expect(en.t(spend.key, spend.vars)).toMatch(/still wait for a decision, so nothing was saved/);
  });

  it('a stale cursor reuses the shared "list changed" text', () => {
    const r = ledgerErrorText(new ApiError(422, { error: 'validation_failed', issues: [{ code: 'invalid_cursor' }] }), 'load', 'en', tEn);
    expect(en.t(r.key)).toBe('The list changed. Reload to start from the first page.');
    expect(ar.t(r.key)).toBe('تغيّرت القائمة. أعد التحميل للبدء من الصفحة الأولى.');
  });

  it('403 says who can do it: payouts need Finance access, a read needs a grant', () => {
    const t = (action: 'receipt' | 'revoke' | 'load') => { const r = ledgerErrorText(new ApiError(403, { message: 'Forbidden' }), action, 'en', tEn); return en.t(r.key, r.vars); };
    expect(t('revoke')).toMatch(/need Finance access/);
    expect(t('receipt')).toMatch(/are Finance actions/);
    expect(t('load')).toMatch(/Ask a Country Manager to grant it/);
  });
});
