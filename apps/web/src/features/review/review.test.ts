import { describe, expect, it } from 'vitest';
import { ApiError } from '../../api/client';
import { createI18n } from '../../i18n';
import {
  approvalSides, approveBody, approvedByYou, canDecide, canReviewQueue, canSeeMoney, canUndo, denyBody, keyFor, moneyErrorText, moneyListErrorText, resolvableFlag, resolveBody, reviewErrorKey, safeguardingBody, zakatBody,
} from './review-model';

const meeting = { date: '2026-12-10', method: 'in_person' as const };
const P = '11111111-1111-4111-8111-111111111111';

describe('decision bodies', () => {
  it('approve needs a program and the meeting date and method', () => {
    expect(approveBody('approve', [], meeting, '')).toBeNull();
    expect(approveBody('approve', [P], { date: '', method: 'in_person' }, '')).toBeNull();
    expect(approveBody('approve', [P], { date: '2026-12-10', method: '' }, '')).toBeNull();
    expect(approveBody('approve', [P], meeting, ' ')).toEqual({ decision: 'approve', programIds: [P], meeting });
    expect(approveBody('waiting_list', [P], meeting, 'ok')).toEqual({ decision: 'waiting_list', programIds: [P], meeting, comment: 'ok' });
  });
  it('deny needs a reason, and a comment for Other', () => {
    expect(denyBody('', '')).toBeNull();
    expect(denyBody('other', ' ')).toBeNull();
    expect(denyBody('other', 'why')).toEqual({ decision: 'deny', reason: 'other', comment: 'why' });
    expect(denyBody('duplicate', '')).toEqual({ decision: 'deny', reason: 'duplicate' });
  });
  it('safeguarding needs a comment when there are concerns', () => {
    expect(safeguardingBody('2026-12-10', 'concerns', '')).toBeNull();
    expect(safeguardingBody('', 'no_concerns', '')).toBeNull();
    expect(safeguardingBody('2026-12-10', 'concerns', 'x')).toEqual({ visitedOn: '2026-12-10', outcome: 'concerns', comment: 'x' });
    expect(safeguardingBody('2026-12-10', 'no_concerns', '')).toEqual({ visitedOn: '2026-12-10', outcome: 'no_concerns' });
  });
  it('zakat review needs an outcome and a reason', () => {
    expect(zakatBody('', 'r')).toBeNull();
    expect(zakatBody('eligible', ' ')).toBeNull();
    expect(zakatBody('eligible', 'r')).toEqual({ outcome: 'eligible', reason: 'r' });
  });
});

describe('canUndo', () => {
  const now = new Date('2026-12-11T20:00:00Z');
  const item = { kind: 'application', status: 'done', decidedBy: 'u1', decidedAt: '2026-12-11T01:00:00Z' } as const;
  it('only application items decided today (UTC) by the same user', () => {
    expect(canUndo(item, 'u1', now)).toBe(true);
    expect(canUndo(item, 'u2', now)).toBe(false);
    expect(canUndo({ ...item, decidedAt: '2026-12-10T23:59:00Z' }, 'u1', now)).toBe(false);
    expect(canUndo({ ...item, kind: 'zakat_review' }, 'u1', now)).toBe(false);
    expect(canUndo({ ...item, status: 'open' }, 'u1', now)).toBe(false);
  });
});

describe('idempotency key', () => {
  it('stays the same for the same body and changes when the body does', () => {
    const k = keyFor();
    const a = k({ a: 1 });
    expect(k({ a: 1 })).toBe(a);
    expect(k({ a: 2 })).not.toBe(a);
  });
});

describe('reviewErrorKey', () => {
  const en = createI18n('en');
  const ar = createI18n('ar');
  const cases: Array<[number, string]> = [
    [422, 'safeguarding_pending'], [403, 'own_intake'], [409, 'already_decided'], [409, 'changed_since'], [409, 'stale_assessment'], [422, 'no_settings'],
    [409, 'not_pending_review'], [422, 'program_unavailable'], [422, 'visit_in_future'], [403, 'not_decider'], [422, 'undo_window_closed'], [409, 'not_decided'], [422, 'wrong_kind'],
  ];
  it('maps every API code to a translated message in both catalogs', () => {
    for (const [status, error] of cases) {
      const key = reviewErrorKey(new ApiError(status, { error, message: 'English text' }));
      expect(en.t(key), error).not.toBe(key);
      expect(ar.t(key), error).not.toBe(key);
      expect(en.t(key)).not.toContain('English text');
    }
  });
  it('shows own_intake as its own message', () => {
    expect(reviewErrorKey(new ApiError(403, { error: 'own_intake' }))).toBe('review.err.own_intake');
    expect(reviewErrorKey(new ApiError(500, {}))).toBe('common.error');
  });
});

describe('Money tab access', () => {
  it('is hidden for a Case Worker and shown for a Country Manager or Finance', () => {
    expect(canSeeMoney(['dashboard', 'beneficiaries', 'assistance_log'])).toBe(false);
    expect(canSeeMoney(['dashboard', 'beneficiaries', 'approve_overrides'])).toBe(true);
    expect(canSeeMoney(['dashboard', 'rates', 'ledger_record_spend'])).toBe(true);
    expect(canSeeMoney(['ledger_payout_revoke'])).toBe(true);
    expect(canReviewQueue(['dashboard', 'rates', 'ledger_record_spend'])).toBe(false);
    expect(canReviewQueue(['beneficiaries'])).toBe(true);
  });
});

describe('flag resolution', () => {
  it('duplicate and pool needs_review can be resolved; pending_rate and held needs_review cannot', () => {
    expect(resolvableFlag('duplicate', 'pool')).toBe(true);
    expect(resolvableFlag('needs_review', 'pool')).toBe(true);
    expect(resolvableFlag('needs_review', 'held_trust')).toBe(false);
    expect(resolvableFlag('pending_rate', 'pool')).toBe(false);
  });
  it('the reason needs 5 characters', () => {
    expect(resolveBody('duplicate', ' abc ')).toBeNull();
    expect(resolveBody('duplicate', ' checked ')).toEqual({ flag: 'duplicate', reason: 'checked' });
  });
});

describe('reversal approvals', () => {
  const view = (needs: Array<'country_manager' | 'finance'>, mgr: string | null, fin: string | null) => ({
    needs, waitingFor: needs.filter((r) => (r === 'country_manager' ? !mgr : !fin)),
    approvals: { manager: mgr ? { by: mgr, at: 't' } : null, finance: fin ? { by: fin, at: 't' } : null },
  });
  it('lists each needed side with who gave it, and what the user can still decide', () => {
    const held = view(['country_manager', 'finance'], 'me', null);
    expect(approvalSides(held, 'me')).toEqual([
      { role: 'country_manager', state: 'given_by_you' }, { role: 'finance', state: 'waiting' },
    ]);
    expect(canDecide(held, 'me', ['approve_overrides'])).toBe(false);
    // one person cannot give both sides: having approved the Country Manager side, the Finance side is not theirs to decide
    expect(canDecide(held, 'me', ['approve_overrides', 'ledger_record_spend'])).toBe(false);
    expect(approvedByYou(held, 'me')).toBe('country_manager');
    expect(canDecide(held, 'other', ['ledger_record_spend'])).toBe(true);
    expect(canDecide(view(['country_manager', 'finance'], null, null), 'me', ['approve_overrides', 'ledger_record_spend'])).toBe(true);
    expect(canDecide(view(['country_manager'], null, null), 'me', ['approve_overrides'])).toBe(true);
    expect(canDecide(view(['country_manager'], null, null), 'me', ['ledger_record_spend'])).toBe(false);
    expect(approvalSides(view(['finance'], null, 'x'), 'me', [])).toEqual([{ role: 'finance', state: 'given' }]);
  });
});

describe('moneyErrorText', () => {
  const en = createI18n('en');
  const ar = createI18n('ar');
  const cases: Array<[number, Record<string, unknown>]> = [
    [422, { error: 'use_rates', flag: 'pending_rate', currency: 'JOD', eventDate: '2026-12-01' }],
    [403, { error: 'country_manager_required', flag: 'duplicate', approverRole: 'country_manager' }],
    [422, { error: 'held_review_not_available', flag: 'needs_review', fundingSource: 'held_trust' }],
    [422, { error: 'flag_not_set', flag: 'duplicate' }],
    [404, { error: 'event_not_found' }],
    [403, { error: 'own_entry', createdKind: 'event', approverRole: 'country_manager' }],
    [403, { error: 'same_approver', approvedSide: 'manager', missingRole: 'finance' }],
    [403, { error: 'waiting_for_other_side', missingRole: 'finance', yourSide: 'manager', yourSideState: 'already_approved' }],
    [409, { error: 'reversal_closed', status: 'done' }],
  ];
  it('every code has English and Arabic text without the API message', () => {
    for (const [status, body] of cases) {
      const x = moneyErrorText(new ApiError(status, { ...body, message: 'English API text' }), 'resolve');
      expect(en.t(x.key, x.vars), String(body.error)).not.toBe(x.key);
      expect(ar.t(x.key, x.vars), String(body.error)).not.toBe(x.key);
      expect(en.t(x.key, x.vars)).not.toContain('English API text');
    }
  });
  it('same_approver names the side already approved and the role still missing', () => {
    const x = moneyErrorText(new ApiError(403, { error: 'same_approver', approvedSide: 'manager', missingRole: 'finance' }), 'decide');
    const text = en.t(x.key, x.vars);
    expect(text).toContain('both a Country Manager and a Finance approval');
    expect(text).toContain('You already approved it as Country Manager');
    expect(text).toContain('a different person with Finance access');
    expect(ar.t(x.key, x.vars)).toMatch(/[\u0600-\u06FF]/);
  });
  it('a flag own_entry reads as a resolution, not a reversal', () => {
    const x = moneyErrorText(new ApiError(403, { error: 'own_entry', createdKind: 'event', approverRole: 'country_manager' }), 'resolve');
    expect(en.t(x.key, x.vars)).toContain('resolve');
  });
  it('a stale cursor says to reload', () => {
    const x = moneyListErrorText(new ApiError(422, { error: 'validation_failed', issues: [{ code: 'invalid_cursor' }] }));
    expect(en.t(x.key)).toBe('The list changed. Reload to start from the first page.');
  });
});
