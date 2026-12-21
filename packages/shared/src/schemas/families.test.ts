import { describe, expect, it } from 'vitest';
import { PersonInputSchema, WealthAnswersSchema, makePersonInputSchema } from './families';
import { ReviewDecisionSchema } from './review';
import { normalizePhone } from '../phone';

const base = { nameAr: 'أحمد', dob: '1980-01-01', gender: 'male', muslim: 'yes', sayyid: 'no', roleInHousehold: 'head' } as const;
const omit = <T extends Record<string, unknown>>(o: T, k: string): Record<string, unknown> => Object.fromEntries(Object.entries(o).filter(([key]) => key !== k));
const wealth = { currency: 'EGP', monthlyIncome: '0', cash: '10.5', gold: '0', silver: '0', otherAssets: '0', owedToThem: '0', debts: '0' };
const pid = '3f0c3c9e-7a4e-4f0e-9d62-1f6a2f1d9b11';
const meeting = { date: '2026-12-11', method: 'in_person' };

describe('PersonInputSchema', () => {
  it('normalizes Arabic-Indic digits in idNumber', () => {
    expect(PersonInputSchema.parse({ ...base, idNumber: '٢٩٨٠١٠١' }).idNumber).toBe('2980101');
  });
  it('accepts the server rule for ID numbers: 5 to 32 letters or digits after canonicalization', () => {
    expect(PersonInputSchema.parse({ ...base, idNumber: 'ab-123 456' }).idNumber).toBe('AB123456');
    expect(PersonInputSchema.safeParse({ ...base, idNumber: '1234' }).success).toBe(false);
    expect(PersonInputSchema.safeParse({ ...base, idNumber: '1'.repeat(32) }).success).toBe(true);
    expect(PersonInputSchema.safeParse({ ...base, idNumber: '1'.repeat(33) }).success).toBe(false);
  });
  it('normalizes a national phone with the country code to E.164', () => {
    const s = makePersonInputSchema('+970');
    expect(s.parse({ ...base, phone: '٠٥٩٩ ١٢٣ ٤٥٦' }).phone).toBe('+970599123456');
  });
  it('rejects a national phone without a country code', () => {
    expect(PersonInputSchema.safeParse({ ...base, phone: '0599123456' }).success).toBe(false);
  });
  it('rejects a person with neither name_ar nor name_en', () => {
    const rest = omit(base, 'nameAr');
    expect(PersonInputSchema.safeParse(rest).success).toBe(false);
    expect(PersonInputSchema.safeParse({ ...rest, nameEn: 'Ahmad' }).success).toBe(true);
  });
  it('rejects a Tri answer outside yes/no/unsure', () => {
    expect(PersonInputSchema.safeParse({ ...base, muslim: 'maybe' }).success).toBe(false);
  });
});

describe('normalizePhone', () => {
  it('handles dashes, 00 prefix and a single leading zero', () => {
    expect(normalizePhone('0599-123-456', '970')).toBe('+970599123456');
    expect(normalizePhone('00970 599 123 456')).toBe('+970599123456');
    expect(normalizePhone('+970599123456', '+20')).toBe('+970599123456');
    expect(normalizePhone('abc', '+970')).toBeNull();
  });
});

describe('WealthAnswersSchema', () => {
  it('accepts amounts in one currency and normalizes digits', () => {
    expect(WealthAnswersSchema.parse({ ...wealth, cash: '١٠٫٥' }).cash).toBe('10.5');
  });
  it('rejects negative amounts', () => {
    expect(WealthAnswersSchema.safeParse({ ...wealth, debts: '-1' }).success).toBe(false);
  });
  it('rejects mixed currencies (an amount object with its own currency)', () => {
    expect(WealthAnswersSchema.safeParse({ ...wealth, cash: { amount: '1', currency: 'USD' } }).success).toBe(false);
  });
  it('rejects too many decimals for the currency', () => {
    expect(WealthAnswersSchema.safeParse({ ...wealth, cash: '1.234' }).success).toBe(false);
  });
});

describe('ReviewDecisionSchema', () => {
  it('rejects deny other without a comment, accepts with one', () => {
    expect(ReviewDecisionSchema.safeParse({ decision: 'deny', reason: 'other' }).success).toBe(false);
    expect(ReviewDecisionSchema.safeParse({ decision: 'deny', reason: 'other', comment: 'x' }).success).toBe(true);
    expect(ReviewDecisionSchema.safeParse({ decision: 'deny', reason: 'criteria' }).success).toBe(true);
  });
  it('accepts an empty program list (the API allows it only after program fit with none chosen)', () => {
    expect(ReviewDecisionSchema.safeParse({ decision: 'approve', programIds: [], meeting }).success).toBe(true);
    expect(ReviewDecisionSchema.safeParse({ decision: 'approve', meeting }).success).toBe(false);
    expect(ReviewDecisionSchema.safeParse({ decision: 'approve', programIds: [pid], meeting }).success).toBe(true);
  });
});
