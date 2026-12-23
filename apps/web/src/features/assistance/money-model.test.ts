import { describe, expect, it } from 'vitest';
import { ApiError } from '../../api/client';
import { createI18n } from '../../i18n';
import { averageRate, canRequestReversal, historyErrorText, isReversible, REVERSAL_ERROR_KEYS, reversalErrorText } from './money-model';

const en = createI18n('en');
const ar = createI18n('ar');
const say = (i18n: ReturnType<typeof createI18n>, e: unknown) => {
  const r = reversalErrorText(e);
  return i18n.t(r.key, r.vars);
};

describe('reversalErrorText', () => {
  it('gives every API refusal code its own key, present in en and ar, filled with no raw placeholder and never the API message', () => {
    const seen = new Set<string>();
    for (const code of Object.keys(REVERSAL_ERROR_KEYS)) {
      const e = new ApiError(409, { error: code, message: 'English for logs', approvedSide: 'manager', missingRole: 'finance', createdKind: 'event', approverRole: 'finance', yourSide: 'finance', yourSideState: 'already_approved', journalKind: 'receipt', status: 'done' });
      const r = reversalErrorText(e);
      expect(r.key, code).toMatch(/^reversal\.err\./);
      for (const [lang, i18n] of [['en', en], ['ar', ar]] as const) {
        const text = i18n.t(r.key, r.vars);
        expect(text, `${code} ${lang}`).not.toBe(r.key);
        expect(text, `${code} ${lang}`).not.toMatch(/English for logs|[{}]|undefined/);
      }
      seen.add(r.key);
    }
    expect(seen.size, 'validation_failed shares its key with nothing else').toBe(Object.keys(REVERSAL_ERROR_KEYS).length);
  });
  it('same_approver says both approvals are needed, from two people, which one is done and which one is missing', () => {
    const e = new ApiError(403, { error: 'same_approver', approvedSide: 'manager', missingRole: 'finance' });
    expect(say(en, e)).toBe('This reversal needs both a Country Manager and a Finance approval, from two different people. You already approved it as Country Manager; a different person with Finance access must approve the other side.');
    expect(say(ar, e)).toMatch(/مدير المكتب.*المالية/s);
    const other = new ApiError(403, { error: 'same_approver', approvedSide: 'finance', missingRole: 'country_manager' });
    expect(say(en, other)).toMatch(/approved it as Finance; a different person with Country Manager access/);
  });
  it('names who must decide when you created the entry, and which approval waits', () => {
    expect(say(en, new ApiError(403, { error: 'own_entry', createdKind: 'event', approverRole: 'country_manager' }))).toMatch(/You created this event.*Another Country Manager must decide/);
    expect(say(en, new ApiError(403, { error: 'waiting_for_other_side', missingRole: 'finance', yourSide: 'manager', yourSideState: 'already_approved' }))).toMatch(/waiting for a Finance approval. The Country Manager approval has already been given/);
  });
  it('says what to do for a spent receipt, a reversed entry and an event to use instead of a journal', () => {
    expect(say(en, new ApiError(409, { error: 'receipt_spent', journalKind: 'receipt' }))).toMatch(/Reverse those spends first/);
    expect(say(en, new ApiError(422, { error: 'already_reversed', targetKind: 'event' }))).toMatch(/event has already been reversed/);
    expect(say(en, new ApiError(422, { error: 'use_event', eventId: 'x' }))).toMatch(/Request a reversal of that event instead/);
  });
  it('maps an unreachable server, a stale list and an unknown failure without a raw code', () => {
    expect(say(en, new TypeError('Failed to fetch'))).toMatch(/will not be sent twice/);
    expect(say(en, new ApiError(500, { error: 'internal_error' }))).not.toMatch(/internal_error|reversal\.err/);
    expect(say(ar, new ApiError(403, { error: 'something_new' }))).not.toMatch(/reversal\.err/);
    const stale = new ApiError(422, { error: 'validation_failed', issues: [{ code: 'invalid_cursor', path: ['cursor'] }] });
    expect(say(en, stale)).toBe('The list changed. Reload to start from the first page.');
  });
});

describe('historyErrorText', () => {
  const stale = new ApiError(422, { error: 'validation_failed', issues: [{ code: 'invalid_cursor', path: ['cursor'], message: 'invalid cursor' }] });
  it('says to reload from the first page when the cursor is stale, in both languages', () => {
    const r = historyErrorText(stale);
    expect(r.key).toBe('history.err.invalidCursor');
    expect(en.t(r.key)).toBe('The list changed. Reload to start from the first page.');
    expect(ar.t(r.key)).not.toBe(r.key);
  });
  it('has its own text for a missing household and for any other failure', () => {
    expect(en.t(historyErrorText(new ApiError(404, { error: 'household_not_found' })).key)).toMatch(/not in the country/);
    expect(historyErrorText(new ApiError(500, {})).key).toBe('history.err.load');
    expect(ar.t('history.err.load')).not.toBe('history.err.load');
  });
});

describe('averageRate', () => {
  it('is local units per USD to 2 decimals, half up', () => {
    expect(averageRate('6882.00', 'ILS', '1860.00')).toBe('3.70');
    expect(averageRate('1000.000', 'JOD', '1410.00')).toBe('0.71');
  });
  it('is null for USD or an empty total', () => {
    expect(averageRate('10.00', 'USD', '10.00')).toBeNull();
    expect(averageRate('0.00', 'ILS', '0.00')).toBeNull();
  });
});

describe('reversal permissions and eligibility', () => {
  it('lets logging, manager and ledger holders request a reversal, and others not', () => {
    for (const p of ['assistance_log', 'approve_overrides', 'ledger_record_spend', 'ledger_payout_revoke']) expect(canRequestReversal(['records', p])).toBe(true);
    expect(canRequestReversal(['records', 'records_edit'])).toBe(false);
  });
  it('only a recorded original can be reversed', () => {
    expect(isReversible({ status: 'recorded', reversesEventId: null })).toBe(true);
    expect(isReversible({ status: 'reversed', reversesEventId: null })).toBe(false);
    expect(isReversible({ status: 'recorded', reversesEventId: 'e1' })).toBe(false);
  });
});
