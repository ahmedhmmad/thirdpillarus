import { describe, expect, it } from 'vitest';
import {
  CollectionInputSchema, CreateDistributionSchema, LocationSchema, MarkInputSchema, AddRecipientsSchema, DuplicateDecisionSchema,
  ReopenSchema, AID_KIND_MAP, AID_KINDS, SCAN_RESULTS, DUPLICATE_OUTCOMES,
} from './distributions';

const id = '11111111-1111-4111-8111-111111111111';
const cash = { kind: 'cash', money: { amount: '100.00', currency: 'ILS' } };
const base = {
  programId: id, title: 'Winter parcels', status: 'scheduled', date: '2026-12-20', locationId: id, fundRule: 'zakat_and_sadaqah',
  fundingSource: 'pool', unit: 'household', currency: 'ILS', items: [cash], disclaimerEn: 'e', disclaimerAr: 'a',
};

describe('CreateDistributionSchema', () => {
  it('accepts one cash item', () => expect(CreateDistributionSchema.safeParse(base).success).toBe(true));
  it('rejects held_trust unless zakat_only', () => {
    expect(CreateDistributionSchema.safeParse({ ...base, fundingSource: 'held_trust' }).success).toBe(false);
    expect(CreateDistributionSchema.safeParse({ ...base, fundingSource: 'held_trust', fundRule: 'zakat_only' }).success).toBe(true);
  });
  it('rejects two items of one kind', () => expect(CreateDistributionSchema.safeParse({ ...base, items: [cash, cash] }).success).toBe(false));
  it('rejects lateUntil before date', () => expect(CreateDistributionSchema.safeParse({ ...base, lateUntil: '2026-12-19' }).success).toBe(false));
  it('accepts lateUntil on or after date', () => expect(CreateDistributionSchema.safeParse({ ...base, lateUntil: '2026-12-20' }).success).toBe(true));
  it('other_aid needs item', () => {
    const other = { kind: 'other_aid', money: { amount: '10.00', currency: 'ILS' } };
    expect(CreateDistributionSchema.safeParse({ ...base, items: [other] }).success).toBe(false);
    expect(CreateDistributionSchema.safeParse({ ...base, items: [{ ...other, item: 'Stoves', quantity: 1 }] }).success).toBe(true);
  });
  it('1 to 6 items', () => {
    expect(CreateDistributionSchema.safeParse({ ...base, items: [] }).success).toBe(false);
    const six = AID_KINDS.map((kind) => ({ kind, money: { amount: '1.00', currency: 'ILS' }, item: 'x' }));
    expect(CreateDistributionSchema.safeParse({ ...base, items: six }).success).toBe(true);
  });
});

describe('LocationSchema', () => {
  const loc = { name: 'Hall', address: 'Main St' };
  it('rejects a foreign map host', () => expect(LocationSchema.safeParse({ ...loc, mapUrl: 'https://evil.example/maps' }).success).toBe(false));
  it('rejects http', () => expect(LocationSchema.safeParse({ ...loc, mapUrl: 'http://maps.google.com/?q=1' }).success).toBe(false));
  it('accepts the allowed hosts', () => {
    for (const u of ['https://maps.app.goo.gl/abc123', 'https://maps.google.com/?q=30.0,31.2', 'https://www.google.com/maps/place/x', 'https://goo.gl/maps/abc']) {
      expect(LocationSchema.safeParse({ ...loc, mapUrl: u }).success, u).toBe(true);
    }
  });
  it('rejects google.com outside /maps', () => expect(LocationSchema.safeParse({ ...loc, mapUrl: 'https://www.google.com/search?q=x' }).success).toBe(false));
});

describe('request schemas', () => {
  it('denied needs a reason, absent does not', () => {
    expect(MarkInputSchema.safeParse({ recipientId: id, status: 'denied' }).success).toBe(false);
    expect(MarkInputSchema.safeParse({ recipientId: id, status: 'denied', reason: 'outside_area' }).success).toBe(true);
    expect(MarkInputSchema.safeParse({ recipientId: id, status: 'absent' }).success).toBe(true);
  });
  it('identityChecked must be true', () => {
    const c = { id, recipientId: id, method: 'manual', mode: 'online', deviceTime: '2026-12-20T10:00:00Z', collectedByPersonId: id };
    expect(CollectionInputSchema.safeParse({ ...c, identityChecked: true }).success).toBe(true);
    expect(CollectionInputSchema.safeParse({ ...c, identityChecked: false }).success).toBe(false);
    expect(CollectionInputSchema.safeParse({ ...c, mode: 'offline', identityChecked: true }).success).toBe(false);
  });
  it('recipient ids are 1..200', () => {
    expect(AddRecipientsSchema.safeParse({ ids: [] }).success).toBe(false);
    expect(AddRecipientsSchema.safeParse({ ids: Array.from({ length: 201 }, () => id) }).success).toBe(false);
  });
  it('reopen reason min 10, double-collection outcome and reason', () => {
    expect(ReopenSchema.safeParse({ reason: 'too short' }).success).toBe(false);
    expect(DUPLICATE_OUTCOMES).toEqual(['keep_as_recorded', 'move_to_sadaqah', 'reverse']);
    expect(DuplicateDecisionSchema.safeParse({ outcome: 'keep_as_recorded' }).success).toBe(true);
    expect(DuplicateDecisionSchema.safeParse({ outcome: 'move_to_sadaqah' }).success).toBe(false);
    expect(DuplicateDecisionSchema.safeParse({ outcome: 'reverse', reason: 'fraud' }).success).toBe(true);
    expect(DuplicateDecisionSchema.safeParse({ outcome: 'reverse', reason: 'other' }).success).toBe(false);
    expect(DuplicateDecisionSchema.safeParse({ outcome: 'reverse', reason: 'other', note: 'abcde' }).success).toBe(true);
    expect(DuplicateDecisionSchema.safeParse({ outcome: 'reverse', reason: 'fraud', note: 'abcd' }).success).toBe(false);
  });
  it('maps every aid kind', () => {
    for (const k of AID_KINDS) expect(AID_KIND_MAP[k]).toBeDefined();
    expect(AID_KIND_MAP.cash).toMatchObject({ type: 'monthly_cash', method: 'cash' });
    expect(AID_KIND_MAP.clothing_voucher).toMatchObject({ type: 'other', method: 'voucher' });
    expect(SCAN_RESULTS).toHaveLength(8);
  });
});
