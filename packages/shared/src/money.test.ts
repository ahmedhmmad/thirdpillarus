import { describe, expect, it } from 'vitest';
import { CurrencyMismatchError, Money, MoneySchema, toUsdMinor } from './money';
import { normalizeDigits } from './digits';

describe('Money', () => {
  it('parses by currency decimals', () => {
    expect(Money.parse('12.345', 'JOD').minor).toBe(12345n);
    expect(() => Money.parse('12.345', 'ILS')).toThrow(/too many decimals/);
  });
  it('throws on currency mismatch', () => {
    expect(() => Money.parse('1', 'EGP').add(Money.parse('1', 'ILS'))).toThrow(CurrencyMismatchError);
  });
  it('adds same-currency amounts', () => {
    expect(Money.parse('1.10', 'USD').add(Money.parse('2.95', 'USD')).toString()).toBe('4.05');
  });
  it('handles negatives and zero', () => {
    expect(Money.parse('-0.05', 'USD').minor).toBe(-5n);
    expect(Money.parse('-0.05', 'USD').toString()).toBe('-0.05');
    expect(Money.parse('-1', 'JOD').toString()).toBe('-1.000');
    expect(Money.parse('0', 'EGP').toString()).toBe('0.00');
    expect(Money.parse('-0', 'EGP').toString()).toBe('0.00');
  });
  it('toString prints full decimals', () => {
    expect(Money.parse('5', 'JOD').toString()).toBe('5.000');
    expect(Money.parse('5.5', 'USD').toString()).toBe('5.50');
    expect(Money.parse('12345.6', 'EGP').toString()).toBe('12345.60');
  });
  it('rejects extra decimals even when they are zeros', () => {
    expect(() => Money.parse('1.230', 'USD')).toThrow(/too many decimals/);
  });
  it('rejects malformed input', () => {
    for (const bad of ['', ' ', '-', '.', '1.2.3', '+1', '--1', '1-', 'abc', '1a', '1,5', '1e3', ' 1', '1 ', '1.']) {
      expect(() => Money.parse(bad, 'USD'), JSON.stringify(bad)).toThrow(/invalid money amount/i);
    }
  });
  it('parses large amounts exactly', () => {
    expect(Money.parse('90071992547409930.01', 'USD').minor).toBe(9007199254740993001n);
  });
  it('parses normalized Arabic input', () => {
    expect(Money.parse(normalizeDigits('١٢٬٣٤٥٫٦'), 'EGP').toString()).toBe('12345.60');
  });
});

describe('toUsdMinor', () => {
  it('rounds half to even', () => {
    expect(toUsdMinor(Money.parse('0.05', 'ILS'), '0.5000000000')).toBe(2n);
    expect(toUsdMinor(Money.parse('0.07', 'ILS'), '0.5000000000')).toBe(4n);
  });
  it('converts JOD', () => {
    expect(toUsdMinor(Money.parse('1.000', 'JOD'), '1.4104372355')).toBe(141n);
  });
  it('handles negatives symmetrically', () => {
    expect(toUsdMinor(Money.parse('-0.05', 'ILS'), '0.5000000000')).toBe(-2n);
    expect(toUsdMinor(Money.parse('-0.07', 'ILS'), '0.5000000000')).toBe(-4n);
  });
  it('handles zero', () => {
    expect(toUsdMinor(Money.parse('0', 'ILS'), '0.5000000000')).toBe(0n);
  });
  it('accepts rates with fewer than 10 decimals or none', () => {
    expect(toUsdMinor(Money.parse('10.00', 'EGP'), '0.02')).toBe(20n);
    expect(toUsdMinor(Money.parse('10.00', 'USD'), '1')).toBe(1000n);
    expect(toUsdMinor(Money.parse('0.05', 'ILS'), '0.5')).toBe(2n);
  });
  it('rejects malformed or over-precise rates', () => {
    expect(() => toUsdMinor(Money.parse('1', 'USD'), '')).toThrow(/invalid rate/i);
    expect(() => toUsdMinor(Money.parse('1', 'USD'), '-0.5')).toThrow(/invalid rate/i);
    expect(() => toUsdMinor(Money.parse('1', 'USD'), '0.12345678901')).toThrow(/invalid rate/i);
  });
  it('is exact at larger magnitudes (half cases)', () => {
    // 1000000.05 ILS * 0.5 = 500000.025 USD = 50000002.5 cents -> even 50000002
    expect(toUsdMinor(Money.parse('1000000.05', 'ILS'), '0.5')).toBe(50000002n);
    // 1000000.07 * 0.5 = 50000003.5 cents -> 50000004
    expect(toUsdMinor(Money.parse('1000000.07', 'ILS'), '0.5')).toBe(50000004n);
    // JOD 3 decimals: 0.005 JOD (5 fils) * 1.0 = 0.5 cents -> 0 ; 0.015 -> 1.5 -> 2
    expect(toUsdMinor(Money.parse('0.005', 'JOD'), '1')).toBe(0n);
    expect(toUsdMinor(Money.parse('0.015', 'JOD'), '1')).toBe(2n);
    expect(toUsdMinor(Money.parse('0.025', 'JOD'), '1')).toBe(2n);
  });
  it('does not lose precision above 2^53', () => {
    expect(toUsdMinor(Money.parse('90071992547409930.01', 'USD'), '1.0000000000')).toBe(9007199254740993001n);
  });
});

describe('Money negate, isPositive, sub', () => {
  it('subtracts exactly', () => {
    expect(Money.parse('5.00', 'ILS').sub(Money.parse('5.01', 'ILS')).toString()).toBe('-0.01');
  });
  it('sub throws across currencies', () => {
    expect(() => Money.parse('1', 'EGP').sub(Money.parse('1', 'ILS'))).toThrow(CurrencyMismatchError);
  });
  it('negate and isPositive', () => {
    expect(Money.parse('1.5', 'USD').negate().toString()).toBe('-1.50');
    expect(Money.parse('1.5', 'USD').isPositive()).toBe(true);
    expect(Money.parse('0', 'USD').isPositive()).toBe(false);
    expect(Money.parse('-1', 'USD').isPositive()).toBe(false);
  });
});

describe('MoneySchema', () => {
  it('accepts valid money DTOs', () => {
    expect(MoneySchema.parse({ amount: '12.34', currency: 'USD' })).toEqual({ amount: '12.34', currency: 'USD' });
  });
  it('rejects bad currency or amount', () => {
    expect(MoneySchema.safeParse({ amount: '12.34', currency: 'EUR' }).success).toBe(false);
    expect(MoneySchema.safeParse({ amount: '12.345', currency: 'USD' }).success).toBe(false);
    expect(MoneySchema.safeParse({ amount: 'x', currency: 'USD' }).success).toBe(false);
  });
});
