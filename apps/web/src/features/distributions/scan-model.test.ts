import { describe, expect, it } from 'vitest';
import { SCAN_RESULTS } from '@bms/shared';
import { newCollectionId, stepFor, toCollectionInput, type ScanResponse } from './scan-model';

const r = (result: ScanResponse['result']): ScanResponse => ({ result });

describe('stepFor', () => {
  it('maps every scan result code to a step', () => {
    const steps = Object.fromEntries(SCAN_RESULTS.map((c) => [c, stepFor(r(c))]));
    expect(steps).toEqual({
      on_list: 'match', on_list_other_station: 'match', not_on_list: 'notlisted', already_collected: 'dup',
      revoked: 'revoked', not_valid_for_distribution: 'invalid', not_eligible_for_fund: 'blocked', unknown_token: 'invalid',
    });
  });
});

describe('collection input', () => {
  it('one id per attempt, a fresh one for the next', () => {
    const a = newCollectionId();
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(newCollectionId()).not.toBe(a);
  });
  it('always says the identity was checked and leaves out an empty station reason', () => {
    const body = toCollectionInput({ id: 'i', recipientId: 'r', collectorId: 'p', deviceTime: '2026-12-12T10:00:00.000Z', stationReason: ' ' });
    expect(body).toEqual({ id: 'i', recipientId: 'r', method: 'scan', mode: 'online', deviceTime: '2026-12-12T10:00:00.000Z', collectedByPersonId: 'p', identityChecked: true });
    expect(toCollectionInput({ id: 'i', recipientId: 'r', collectorId: 'p', deviceTime: 'x', stationReason: ' far ' }).otherStationReason).toBe('far');
  });
});
