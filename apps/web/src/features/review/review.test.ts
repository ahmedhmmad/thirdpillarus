import { describe, expect, it } from 'vitest';
import { ApiError } from '../../api/client';
import { createI18n } from '../../i18n';
import { approveBody, canUndo, denyBody, keyFor, reviewErrorKey, safeguardingBody, zakatBody } from './review-model';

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
