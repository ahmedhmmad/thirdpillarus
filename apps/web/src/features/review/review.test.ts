import { describe, expect, it } from 'vitest';
import { REVIEW_REASONS } from '@bms/shared';
import arCatalog from '../../../../../packages/shared/src/i18n/ar.json';
import enCatalog from '../../../../../packages/shared/src/i18n/en.json';
import { ApiError } from '../../api/client';
import { createI18n } from '../../i18n';
import {
  approvalSides, approveBody, approvedByYou, canDecide, canReviewQueue, canSeeDistributions, canSeeMoney, canUndo, daysAgoText, daysWaiting, decisionBody, decisionErrorText, denyBody, groupReviewItems, heldActions, heldErrorText, isOverdue, itemText, keyFor, moneyErrorText, moneyListErrorText, periodBounds, readDonePeriod, resolvableFlag, resolveBody, reviewErrorKey, safeguardingBody, zakatBody,
  type FlaggedEvent,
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
    [409, 'not_on_waiting_list'], [409, 'not_waiting_for_program'], [409, 'not_in_program'],
  ];
  it('maps every API code to a translated message in both catalogs', () => {
    for (const [status, error] of cases) {
      const key = reviewErrorKey(new ApiError(status, { error, message: 'English text' }));
      expect(key).toBe(`review.err.${error}`);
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
  it('offers each side its own held-zakat decisions, and nothing while a second collection is undecided', () => {
    const e = (heldState: FlaggedEvent['heldState'], over: Partial<FlaggedEvent> = {}) => ({ heldState, flags: ['needs_review'] as FlaggedEvent['flags'], createdBy: 'other', recordedBy: null, ...over });
    const CM = ['approve_overrides'];
    const FIN = ['ledger_record_spend'];
    expect(heldActions(e('held'), CM, 'me')).toEqual(['approve', 'move_to_sadaqah', 'reject']);
    // either side may reject a waiting handover, but only a Country Manager approves or moves it
    expect(heldActions(e('held'), FIN, 'me')).toEqual(['reject']);
    expect(heldActions(e('held', { createdBy: 'me' }), FIN, 'me')).toEqual([]);
    expect(heldActions(e('approved'), FIN, 'me')).toEqual(['post', 'reject']);
    // a Country Manager can still take it out of Finance's hands, with their own approval undone or not
    expect(heldActions(e('approved'), CM, 'me')).toEqual(['move_to_sadaqah', 'reject']);
    expect(heldActions(e('approved'), [...CM, ...FIN], 'me')).toEqual(['post', 'move_to_sadaqah', 'reject']);
    expect(heldActions(e('approved', { approvedByMe: true }), [...CM, ...FIN], 'me')).toEqual(['move_to_sadaqah', 'reject']);
    expect(heldActions(e('approved', { approvedByMe: true }), FIN, 'me')).toEqual(['reject']);
    expect(heldActions(e('rejected'), CM, 'me')).toEqual(['move_to_sadaqah', 'reject']);
    expect(heldActions(e('rejected'), FIN, 'me')).toEqual([]);
    expect(heldActions(e(undefined), [...CM, ...FIN], 'me')).toEqual([]);
    expect(heldActions(e('held', { createdBy: 'me' }), CM, 'me')).toEqual([]);
    // sent by a hub: the person who handed it over is not the sender
    expect(heldActions(e('held', { recordedBy: { id: 'me', nameAr: null, nameEn: 'Me' } }), CM, 'me')).toEqual([]);
    expect(heldActions(e('held'), CM, undefined)).toEqual([]);
    for (const state of ['held', 'approved', 'rejected'] as const) expect(heldActions(e(state, { flags: ['needs_review', 'duplicate'] }), [...CM, ...FIN], 'me')).toEqual([]);
  });

  it('every reason for review the server knows has words in both languages', () => {
    for (const words of [enCatalog.review.money.reason, arCatalog.review.money.reason] as Record<string, string>[]) for (const r of [...REVIEW_REASONS, 'other']) expect(words[r], r).toBeTruthy();
  });

  it('duplicate and pool needs_review can be resolved; pending_rate, held needs_review and the repeat of a waiting handover cannot', () => {
    const pool = { fund: 'zakat' as const, fundingSource: 'pool' as const, reviewReasons: [] as FlaggedEvent['reviewReasons'] };
    const held = { fund: 'zakat' as const, fundingSource: 'held_trust' as const, reviewReasons: [] as FlaggedEvent['reviewReasons'] };
    expect(resolvableFlag('duplicate', pool)).toBe(true);
    expect(resolvableFlag('needs_review', pool)).toBe(true);
    expect(resolvableFlag('pending_rate', pool)).toBe(false);
    expect(resolvableFlag('needs_review', held)).toBe(false);
    expect(resolvableFlag('duplicate', held)).toBe(true);
    expect(resolvableFlag('duplicate', { ...held, heldState: 'held' })).toBe(false);
    // the server refuses zakat for a person who was not eligible (zakat_needs_eligibility); the same aid paid as sadaqah is fine
    expect(resolvableFlag('needs_review', { ...pool, reviewReasons: ['not_eligible'] })).toBe(false);
    expect(resolvableFlag('duplicate', { ...pool, reviewReasons: ['not_eligible'] })).toBe(true);
    expect(resolvableFlag('needs_review', { ...pool, fund: 'sadaqah', reviewReasons: ['not_eligible'] })).toBe(true);
    expect(resolvableFlag('needs_review', { ...pool, reviewReasons: ['recipient_marked'] })).toBe(true);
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
    expect(approvalSides(view(['finance'], null, 'x'), 'me')).toEqual([{ role: 'finance', state: 'given' }]);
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
    [422, { error: 'zakat_needs_eligibility', flag: 'needs_review' }],
    [409, { error: 'held_duplicate_open' }],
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
      expect(en.t(x.key, x.vars)).not.toMatch(/English API text|on our side/);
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

describe('heldErrorText: every refusal of a held-zakat decision says why and who can act', () => {
  const en = createI18n('en');
  const ar = createI18n('ar');
  const refusals: Array<[number, Record<string, unknown>, RegExp]> = [
    [409, { error: 'held_review_state', state: 'held' }, /Country Manager must approve.*before Finance/],
    [409, { error: 'held_review_state', state: 'approved' }, /already approved.*Finance/],
    [409, { error: 'held_review_state', state: 'posted' }, /already posted/],
    [409, { error: 'held_review_state', state: 'rejected' }, /already rejected.*Country Manager/],
    [409, { error: 'held_review_state', state: 'reversed' }, /already reversed/],
    [409, { error: 'held_review_state', state: 'reversal_open' }, /reversal.*Country Manager/],
    [409, { error: 'held_review_state' }, /Someone else.*Reload/],
    [409, { error: 'held_duplicate_open' }, /collected twice.*Country Manager.*Distributions/],
    [409, { error: 'held_not_eligible' }, /not eligible for zakat.*Country Manager.*sadaqah/],
    [409, { error: 'held_no_wakalah' }, /wakalah.*Country Manager.*sadaqah/],
    [403, { error: 'held_same_approver' }, /You approved.*different person with Finance access/],
    [409, { error: 'insufficient_balance', currency: 'USD' }, /held for this person is less.*Finance can record.*Country Manager/],
    [409, { error: 'account_closed' }, /paid out.*closed.*Country Manager/],
    [403, { error: 'own_entry', createdKind: 'event', approverRole: 'country_manager' }, /You recorded this handover.*Another Country Manager/],
    [403, { error: 'own_entry', createdKind: 'event', approverRole: 'finance' }, /You recorded this handover.*Finance access/],
    [404, { error: 'event_not_found' }, /not in the country/],
    [403, { error: 'forbidden' }, /Country Manager approves.*Finance/],
    [403, { error: 'permission_denied', missingPermission: 'approve_overrides', params: { needsRole: 'country_manager, system_admin' } }, /Approve overrides.*Country manager/],
    [409, { error: 'distribution_closed', params: { needsPermission: 'distributions' } }, /closed/],
  ];
  it('in English and Arabic, never as a problem on our side and never with the API message', () => {
    for (const [status, body, says] of refusals) {
      const e = new ApiError(status, { ...body, message: 'English API text' });
      const name = `${String(body.error)} ${String(body.state ?? '')}`;
      const words = heldErrorText(e, en.t);
      expect(words, name).toMatch(says);
      expect(words, name).not.toMatch(/on our side|English API text|review\.money|errors\.|[{}]/);
      const arabic = heldErrorText(e, ar.t);
      expect(arabic, name).toMatch(/[\u0600-\u06FF]/);
      expect(arabic, name).not.toMatch(/review\.money|errors\.|[{}\u0660-\u0669]|من جهتنا/);
    }
  });
  it('a lost connection says that nothing was changed', () => {
    expect(heldErrorText(new TypeError('Failed to fetch'), en.t)).toBe('Could not reach the server. Check the connection and try again; nothing was changed.');
  });
});

describe('the Distributions tab (collected twice, families added at the table, closed without a sheet)', () => {
  it('only approve_overrides sees it', () => {
    expect(canSeeDistributions(['approve_overrides'])).toBe(true);
    expect(canSeeDistributions(['beneficiaries', 'assistance_log', 'distributions'])).toBe(false);
    expect(canSeeDistributions(['ledger_record_spend'])).toBe(false);
  });
  it('groups the list into its three kinds, oldest first within each', () => {
    const it = (kind: string, id: string) => ({ kind, id }) as never;
    const g = groupReviewItems([it('duplicate', 'a'), it('missing_sheet', 'b'), it('override', 'c'), it('duplicate', 'd')]);
    expect(g.duplicate.map((x) => x.id)).toEqual(['a', 'd']);
    expect(g.override.map((x) => x.id)).toEqual(['c']);
    expect(g.missing_sheet.map((x) => x.id)).toEqual(['b']);
  });
  it('Keep as recorded needs no reason; Move to sadaqah and Reverse need one; Other needs a note', () => {
    expect(decisionBody('', '', '')).toBeNull();
    expect(decisionBody('keep_as_recorded', '', '')).toEqual({ outcome: 'keep_as_recorded' });
    expect(decisionBody('keep_as_recorded', 'fraud', ' ')).toEqual({ outcome: 'keep_as_recorded', reason: 'fraud' });
    expect(decisionBody('move_to_sadaqah', '', '')).toBeNull();
    expect(decisionBody('reverse', 'staff_error', '')).toEqual({ outcome: 'reverse', reason: 'staff_error' });
    expect(decisionBody('reverse', 'other', ' ')).toBeNull();
    expect(decisionBody('reverse', 'other', 'abc')).toBeNull();
    expect(decisionBody('move_to_sadaqah', 'other', ' Gave it twice by mistake ')).toEqual({ outcome: 'move_to_sadaqah', reason: 'other', note: 'Gave it twice by mistake' });
  });
  const en = createI18n('en');
  const ar = createI18n('ar');
  const refused = (status: number, error: string, params: Record<string, unknown> = {}) => new ApiError(status, { error, message: 'English API text', params });
  it('every refusal of a decision says why and who or what is needed, in both languages, with no raw code', () => {
    const cases: Array<[ApiError, RegExp]> = [
      [refused(403, 'own_entry', { needsRole: 'Country Manager' }), /Country manager/],
      [refused(409, 'already_decided', { previousAt: '2026-12-14T09:00:00.000Z' }), /14 Dec 2026/],
      [refused(409, 'duplicate_already_reversed'), /Keep as recorded/],
      [refused(409, 'decision_needs_reopen', { distributionRef: 'DST-GZ-0031', needsPermission: 'approve_overrides' }), /DST-GZ-0031.*Approve overrides/],
      [refused(409, 'reversal_open'), /open reversal/],
    ];
    for (const [e, re] of cases) {
      const text = decisionErrorText(e, en.t.bind(en), 'UTC', 'en');
      expect(text, String(e.body)).toMatch(re);
      expect(text).not.toMatch(/approve_overrides|English API text/);
      const arText = decisionErrorText(e, ar.t.bind(ar), 'UTC', 'ar');
      expect(arText).toMatch(/[\u0600-\u06FF]/);
      expect(arText).not.toMatch(/approve_overrides|English API text/);
    }
  });
});

describe('a queue row', () => {
  const now = new Date('2026-12-20T12:00:00Z');
  const en = createI18n('en');
  const ar = createI18n('ar');
  const home = { source: 'invitation', people: 5, familyType: 'single_mother' };
  it('counts whole days, and is overdue after more than seven', () => {
    expect(daysWaiting('2026-12-20T01:00:00Z', now)).toBe(0);
    expect(daysWaiting('2026-12-21T01:00:00Z', now)).toBe(0);
    expect(isOverdue('2026-12-13T12:00:00Z', now)).toBe(false);
    expect(isOverdue('2026-12-12T12:00:00Z', now)).toBe(true);
  });
  it('says how the application came in, or what is missing and for how many people', () => {
    expect(itemText({ kind: 'application', household: home, missingDocuments: null }, en.t, 'en')).toBe('Submitted via invitation link · 5 people · Single mother');
    expect(itemText({ kind: 'missing_documents', household: home, missingDocuments: [{ nameAr: 'صورة', nameEn: 'Portrait photo', people: 2 }] }, en.t, 'en')).toBe('Portrait photo missing for 2 people');
    expect(itemText({ kind: 'missing_documents', household: home, missingDocuments: [{ nameAr: 'صورة', nameEn: 'Portrait photo', people: 2 }] }, ar.t, 'ar')).toBe('صورة: ناقص لدى شخصين');
    // the documents were completed meanwhile: the row still says who it is about
    expect(itemText({ kind: 'missing_documents', household: home, missingDocuments: [] }, en.t, 'en')).toBe('5 people · Single mother');
    expect(itemText({ kind: 'application', household: { source: 'staff', people: 1, familyType: null }, missingDocuments: null }, en.t, 'en')).toBe('Entered by staff · 1 person');
  });
});

describe('the period of Completed reviews', () => {
  const now = new Date('2026-12-20T12:00:00Z');
  it('starts at the last 7 days and ignores an unknown or reversed range', () => {
    expect(readDonePeriod(new URLSearchParams(''))).toEqual({ kind: '7' });
    expect(readDonePeriod(new URLSearchParams('within=30'))).toEqual({ kind: '30' });
    expect(readDonePeriod(new URLSearchParams('within=99'))).toEqual({ kind: '7' });
    expect(readDonePeriod(new URLSearchParams('from=2026-12-10&to=2026-12-01'))).toEqual({ kind: '7' });
    expect(readDonePeriod(new URLSearchParams('from=2026-12-01&to=2026-12-10'))).toEqual({ kind: 'custom', from: '2026-12-01', to: '2026-12-10' });
  });
  it('covers both custom days whole, across a month end', () => {
    expect(periodBounds({ kind: '7' }, 'Asia/Gaza', now)).toEqual({ since: '2026-12-13T12:00:00.000Z' });
    expect(periodBounds({ kind: 'custom', from: '2026-11-30', to: '2026-11-30' }, 'Asia/Gaza')).toEqual({ since: '2026-11-29T22:00:00.000Z', until: '2026-11-30T22:00:00.000Z' });
    // Cairo in summer time; and the night the clocks jump from 00:00 to 01:00, when the day starts at the jump.
    expect(periodBounds({ kind: 'custom', from: '2026-07-01', to: '2026-07-01' }, 'Africa/Cairo').since).toBe('2026-06-30T21:00:00.000Z');
    expect(periodBounds({ kind: 'custom', from: '2026-04-24', to: '2026-04-24' }, 'Africa/Cairo')).toEqual({ since: '2026-04-23T22:00:00.000Z', until: '2026-04-24T21:00:00.000Z' });
  });
  it('says when in words, by the calendar day of the country', () => {
    const at = new Date('2026-12-20T07:00:00Z'); // 09:00 in Gaza
    expect(daysAgoText('2026-12-19T22:30:00Z', 'en', 'Asia/Gaza', at)).toBe('Today');
    expect(daysAgoText('2026-12-19T21:30:00Z', 'en', 'Asia/Gaza', at)).toBe('Yesterday');
    expect(daysAgoText('2026-12-17T21:00:00Z', 'en', 'Asia/Gaza', at)).toBe('3 days ago');
    expect(daysAgoText('2026-12-17T21:00:00Z', 'ar', 'Asia/Gaza', at)).toContain('3');
  });
});
