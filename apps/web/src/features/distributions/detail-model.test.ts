import { describe, expect, it } from 'vitest';
import { canRequestReversal, closeState, emergencyPayload, emergencyStart, exceptionCounts, kpiExceptions, recipientActions, valueGiven, perUnit, tally, type DistView } from './detail-model';

const perms = { collecting: true, afterMainDay: false, canReverse: true };

describe('recipientActions', () => {
  it('a waiting family can be marked received, denied or not present', () => {
    expect(recipientActions({ status: 'waiting' }, perms).map((a) => a.kind)).toEqual(['receive', 'deny', 'absent']);
  });
  it('offers Undo for Received only as a reversal request', () => {
    expect(recipientActions({ status: 'collected' }, perms).map((a) => a.kind)).toEqual(['request_reversal']);
    expect(recipientActions({ status: 'collected' }, { ...perms, canReverse: false })).toEqual([]);
  });
  it('offers an immediate Undo for Denied and Not present', () => {
    expect(recipientActions({ status: 'denied' }, perms).map((a) => a.kind)).toEqual(['undo']);
    expect(recipientActions({ status: 'absent' }, perms).map((a) => a.kind)).toEqual(['receive', 'undo']);
  });
  it('after the main day a Not present family is collected late', () => {
    expect(recipientActions({ status: 'absent' }, { ...perms, afterMainDay: true }).map((a) => a.kind)).toEqual(['late', 'undo']);
  });
  it('offers nothing when the distribution is not collecting (closed, pending) or the row is removed', () => {
    expect(recipientActions({ status: 'waiting' }, { ...perms, collecting: false })).toEqual([]);
    expect(recipientActions({ status: 'collected' }, { ...perms, collecting: false })).toEqual([]);
    expect(recipientActions({ status: 'removed' }, perms)).toEqual([]);
  });
});

describe('kpiExceptions', () => {
  it('sums the parts and drops the ones that are zero', () => {
    expect(kpiExceptions({ notOnList: 2, denied: 0, notEligible: 1 })).toEqual({ total: 3, parts: [{ key: 'notOnList', count: 2 }, { key: 'notEligible', count: 1 }] });
    expect(kpiExceptions({ notOnList: 0, denied: 0, notEligible: 0 })).toEqual({ total: 0, parts: [] });
  });
});

describe('reversal permission and exceptions', () => {
  it('any 3a reversal-request permission allows asking; records alone does not', () => {
    expect(canRequestReversal(['assistance_log'])).toBe(true);
    expect(canRequestReversal(['approve_overrides'])).toBe(true);
    expect(canRequestReversal(['ledger_record_spend'])).toBe(true);
    expect(canRequestReversal(['records', 'distributions'])).toBe(false);
  });
  it('feeds the duplicate count from the distribution into the tile', () => {
    const c = exceptionCounts([], 2);
    expect(kpiExceptions({ ...c, notOnList: 1, denied: 1 })).toEqual({ total: 4, parts: [{ key: 'notOnList', count: 1 }, { key: 'duplicate', count: 2 }, { key: 'denied', count: 1 }] });
  });
});

describe('closeState', () => {
  const open = { status: 'scheduled' };
  it('is blocked with the count when collections wait for an exchange rate', () => {
    const s = closeState(open, 1, 3);
    expect(s).toMatchObject({ label: 'close', blocked: true });
    expect(s.note).toEqual({ key: 'distributions.detail.close.blockedRate', vars: { count: 3 } });
  });
  it('says the sheet is missing but allows closing', () => {
    expect(closeState(open, 0, 0)).toMatchObject({ label: 'close', blocked: false, note: { key: 'distributions.detail.close.noSheet' } });
    expect(closeState(open, 2, 0)).toMatchObject({ blocked: false, note: { key: 'distributions.detail.close.sheetAttached' } });
  });
  it('a closed distribution shows Closed, with the missing-sheet note when there is none', () => {
    expect(closeState({ status: 'closed' }, 0, 0)).toMatchObject({ label: 'closed', blocked: true, note: { key: 'distributions.detail.close.closedNoSheet' } });
    expect(closeState({ status: 'closed' }, 1, 0)).toMatchObject({ label: 'closed', note: { key: 'distributions.detail.close.closedWithSheet' } });
  });
  it('a pending distribution cannot close yet', () => {
    expect(closeState({ status: 'pending' }, 0, 0)).toMatchObject({ blocked: true, note: { key: 'distributions.detail.close.notScheduled' } });
  });
});

describe('totals', () => {
  const items = [{ money: { amount: '45.00', currency: 'ILS' as const } }, { money: { amount: '10.50', currency: 'ILS' as const } }];
  it('adds the items per household and for everyone collected', () => {
    expect(perUnit(items, 'ILS').toString()).toBe('55.50');
    expect(valueGiven(items, 'ILS', 3).toString()).toBe('166.50');
  });
  it('counts statuses', () => {
    expect(tally([{ status: 'collected' }, { status: 'collected' }, { status: 'waiting' }, { status: 'absent' }, { status: 'denied' }, { status: 'removed' }])).toEqual({ collected: 2, waiting: 1, absent: 1, denied: 1 });
  });
});

describe('emergencyPayload', () => {
  const d = { title: 'Cash', date: '2026-12-23', lateUntil: '2026-12-24', startTime: '09:00:00', endTime: null, location: { id: 'l1' } } as DistView;
  it('sends only what changed', () => {
    expect(emergencyPayload(d, emergencyStart(d))).toBeNull();
    expect(emergencyPayload(d, { ...emergencyStart(d), locationId: 'l2', endTime: '15:00' })).toEqual({ locationId: 'l2', endTime: '15:00' });
  });
  it('an emptied late date or time takes it away; an emptied title or date changes nothing', () => {
    expect(emergencyPayload(d, { ...emergencyStart(d), lateUntil: '' })).toEqual({ lateUntil: null });
    expect(emergencyPayload(d, { ...emergencyStart(d), startTime: '' })).toEqual({ startTime: null });
    expect(emergencyPayload(d, { ...emergencyStart(d), title: ' ', date: '' })).toBeNull();
  });
});
