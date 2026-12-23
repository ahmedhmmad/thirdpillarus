import { describe, expect, it } from 'vitest';
import {
  LogAssistanceSchema, ReceiptSchema, OpeningBalanceSchema, ConversionSchema, RevokePayoutSchema, PayoutDueSchema, PAYOUT_METHODS,
  HeldReviewSchema, ReversalRequestSchema, ReversalDecisionSchema, ResolveFlagSchema,
} from './money';
import { ROLE_PERMISSIONS, PERMISSIONS, LOCKED } from '../permissions';

const id = '11111111-1111-4111-8111-111111111111';
const base = {
  personId: id, collectedByPersonId: id, programId: id, type: 'monthly_cash', method: 'cash',
  money: { amount: '500.500', currency: 'JOD' }, fund: 'zakat', fundingSource: 'pool', eventDate: '2026-12-01',
};

describe('LogAssistanceSchema', () => {
  it('accepts a valid JOD event', () => expect(LogAssistanceSchema.safeParse(base).success).toBe(true));
  it('rejects too many decimals and zero', () => {
    expect(LogAssistanceSchema.safeParse({ ...base, money: { amount: '12.3456', currency: 'JOD' } }).success).toBe(false);
    expect(LogAssistanceSchema.safeParse({ ...base, money: { amount: '0', currency: 'JOD' } }).success).toBe(false);
    expect(LogAssistanceSchema.safeParse({ ...base, money: { amount: '-5', currency: 'JOD' } }).success).toBe(false);
  });
  it('rejects held_trust with sadaqah', () => {
    expect(LogAssistanceSchema.safeParse({ ...base, fund: 'sadaqah', fundingSource: 'held_trust' }).success).toBe(false);
    expect(LogAssistanceSchema.safeParse({ ...base, fundingSource: 'held_trust' }).success).toBe(true);
  });
  it('requires typeOther for other, item and quantity for in_kind', () => {
    expect(LogAssistanceSchema.safeParse({ ...base, type: 'other' }).success).toBe(false);
    expect(LogAssistanceSchema.safeParse({ ...base, type: 'other', typeOther: 'Funeral' }).success).toBe(true);
    expect(LogAssistanceSchema.safeParse({ ...base, method: 'in_kind' }).success).toBe(false);
    expect(LogAssistanceSchema.safeParse({ ...base, method: 'in_kind', item: 'Blanket' }).success).toBe(false);
    expect(LogAssistanceSchema.safeParse({ ...base, method: 'in_kind', item: 'Blanket', quantity: 2 }).success).toBe(true);
    expect(LogAssistanceSchema.safeParse({ ...base, method: 'in_kind', item: 'Blanket', quantity: 0 }).success).toBe(false);
  });
});

describe('oversized amounts and quantities', () => {
  it('accepts exactly the cap and refuses one minor unit more, with a message that names the problem', () => {
    // 10^13 minor units: 100000000000.00 in a 2-digit currency, 10000000000.000 in JOD
    expect(LogAssistanceSchema.safeParse({ ...base, money: { amount: '10000000000.000', currency: 'JOD' } }).success).toBe(true);
    const r = LogAssistanceSchema.safeParse({ ...base, money: { amount: '10000000000.001', currency: 'JOD' } });
    expect(r.success).toBe(false);
    if (!r.success) expect(r.error.issues[0]).toMatchObject({ path: ['money', 'amount'], message: expect.stringMatching(/^amount_too_large:/) });
    expect(LogAssistanceSchema.safeParse({ ...base, money: { amount: '99999999999999999999.99', currency: 'ILS' } }).success).toBe(false);
  });
  it('applies to receipts, opening balances and conversions too', () => {
    const big = { amount: '99999999999999999999.99', currency: 'ILS' };
    expect(ReceiptSchema.safeParse({ personId: id, money: big, donorRef: 'D-1', receivedOn: '2026-12-01', scope: 'orphan' }).success).toBe(false);
    expect(OpeningBalanceSchema.safeParse({ personId: id, money: big, sourceRef: 'x', asOf: '2026-01-01' }).success).toBe(false);
    expect(ConversionSchema.safeParse({ personId: id, from: big, toCurrency: 'USD', reason: 'x' }).success).toBe(false);
  });
  it('caps the in-kind quantity at 100000', () => {
    const k = { ...base, method: 'in_kind', item: 'Blanket' };
    expect(LogAssistanceSchema.safeParse({ ...k, quantity: 100000 }).success).toBe(true);
    const r = LogAssistanceSchema.safeParse({ ...k, quantity: 100001 });
    expect(r.success).toBe(false);
    if (!r.success) expect(r.error.issues[0]!.message).toMatch(/^quantity_too_large:/);
  });
});

describe('ledger schemas', () => {
  const money = { amount: '10.00', currency: 'ILS' };
  it('ReceiptSchema donorRef is a code only', () => {
    const r = { personId: id, money, receivedOn: '2026-12-01', scope: 'orphan' };
    expect(ReceiptSchema.safeParse({ ...r, donorRef: 'D-2214' }).success).toBe(true);
    expect(ReceiptSchema.safeParse({ ...r, donorRef: 'D 2214' }).success).toBe(false);
    expect(ReceiptSchema.safeParse({ ...r, donorRef: 'Ahmed Ali' }).success).toBe(false);
  });
  it('opening, conversion, revoke', () => {
    expect(OpeningBalanceSchema.safeParse({ personId: id, money, sourceRef: 'ledger-2025', asOf: '2026-01-01' }).success).toBe(true);
    expect(OpeningBalanceSchema.safeParse({ personId: id, money, sourceRef: '', asOf: '2026-01-01' }).success).toBe(false);
    expect(ConversionSchema.safeParse({ personId: id, from: money, toCurrency: 'USD', reason: 'x' }).success).toBe(true);
    expect(RevokePayoutSchema.safeParse({ wakalahId: id, reason: 'x', method: 'cash' }).success).toBe(true);
  });
  it('payouts pay money out, never in kind', () => {
    expect(PAYOUT_METHODS).toEqual(['mobile_wallet', 'cash', 'bank_transfer', 'voucher']);
    expect(RevokePayoutSchema.safeParse({ wakalahId: id, reason: 'x', method: 'in_kind' }).success).toBe(false);
    expect(RevokePayoutSchema.safeParse({ wakalahId: id, reason: ' ', method: 'cash' }).success).toBe(false);
  });
  it('PayoutDueSchema: person, currency, method, reason; reference optional', () => {
    const ok = { personId: id, currency: 'ILS', method: 'bank_transfer', reason: 'reversed spend after the wakalah ended' };
    expect(PayoutDueSchema.parse({ ...ok, reference: ' TX-1 ' })).toEqual({ ...ok, reference: 'TX-1' });
    expect(PayoutDueSchema.safeParse(ok).success).toBe(true);
    expect(PayoutDueSchema.safeParse({ ...ok, currency: 'EUR' }).success).toBe(false);
    expect(PayoutDueSchema.safeParse({ ...ok, method: 'in_kind' }).success).toBe(false);
    expect(PayoutDueSchema.safeParse({ ...ok, reason: '' }).success).toBe(false);
    expect(PayoutDueSchema.safeParse({ ...ok, personId: 'x' }).success).toBe(false);
    expect(PayoutDueSchema.safeParse({ ...ok, reference: 'x'.repeat(101) }).success).toBe(false);
  });
});

describe('reversal schemas', () => {
  it('request needs a 10 char reason', () => {
    expect(ReversalRequestSchema.safeParse({ target: 'event', targetId: id, reason: 'too short' }).success).toBe(false);
    expect(ReversalRequestSchema.safeParse({ target: 'event', targetId: id, reason: 'entered twice by mistake' }).success).toBe(true);
  });
  it('decision needs a comment on reject', () => {
    expect(ReversalDecisionSchema.safeParse({ decision: 'reject' }).success).toBe(false);
    expect(ReversalDecisionSchema.safeParse({ decision: 'reject', comment: 'no' }).success).toBe(true);
    expect(ReversalDecisionSchema.safeParse({ decision: 'approve' }).success).toBe(true);
  });
  it('resolve flag', () => {
    expect(ResolveFlagSchema.safeParse({ flag: 'duplicate', reason: 'abcd' }).success).toBe(false);
    expect(ResolveFlagSchema.safeParse({ flag: 'duplicate', reason: 'checked' }).success).toBe(true);
  });
  it('a held handover: four decisions, each with a reason of 5 characters or more', () => {
    for (const decision of ['approve', 'post', 'reject', 'move_to_sadaqah']) expect(HeldReviewSchema.safeParse({ decision, reason: 'checked' }).success).toBe(true);
    expect(HeldReviewSchema.safeParse({ decision: 'reverse', reason: 'checked' }).success).toBe(false);
    expect(HeldReviewSchema.safeParse({ decision: 'approve', reason: '  ab ' }).success).toBe(false);
  });
});

describe('assistance_log permission', () => {
  it('is held by case_worker and country_manager only, and not locked', () => {
    expect(PERMISSIONS).toContain('assistance_log');
    expect(ROLE_PERMISSIONS.case_worker).toContain('assistance_log');
    expect(ROLE_PERMISSIONS.country_manager).toContain('assistance_log');
    expect(ROLE_PERMISSIONS.system_admin).not.toContain('assistance_log');
    expect(ROLE_PERMISSIONS.finance).not.toContain('assistance_log');
    expect(LOCKED.assistance_log).toBeUndefined();
  });
});
