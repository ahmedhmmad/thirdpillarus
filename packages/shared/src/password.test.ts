import { describe, expect, it } from 'vitest';
import { generateTemporaryPassword, PASSWORD_POLICY, PASSWORD_SYMBOLS, TemporaryPasswordSchema } from './password';

const ok = (p: string) => TemporaryPasswordSchema.safeParse(p).success;

describe('TemporaryPasswordSchema (mirrors the Cognito pool policy)', () => {
  it('uses the CDK values', () => {
    expect(PASSWORD_POLICY).toEqual({ minLength: 12, requireDigits: true, requireLowercase: true, requireUppercase: true, requireSymbols: true });
  });
  it('accepts a compliant password', () => {
    expect(ok('Abcdefgh123!')).toBe(true);
  });
  it.each([
    ['too short', 'Abcdefg12!'],
    ['no upper case', 'abcdefgh123!'],
    ['no lower case', 'ABCDEFGH123!'],
    ['no digit', 'Abcdefghijk!'],
    ['no symbol', 'Abcdefgh1234'],
    ['only a non-ASCII symbol', 'Abcdefgh123é'],
    ['leading space', ' Abcdefgh123!'],
    ['trailing space', 'Abcdefgh123! '],
    ['longer than 256', `Aa1!${'x'.repeat(253)}`],
  ])('rejects %s', (_why, p) => {
    expect(ok(p)).toBe(false);
  });
});

describe('generateTemporaryPassword', () => {
  it('always satisfies the policy and only uses ASCII letters, digits and the listed symbols', () => {
    for (let i = 0; i < 500; i++) {
      const p = generateTemporaryPassword();
      expect(ok(p)).toBe(true);
      expect(p).toHaveLength(16);
      for (const ch of p) expect(/[A-Za-z0-9]/.test(ch) || PASSWORD_SYMBOLS.includes(ch)).toBe(true);
    }
  });
  it('is not repetitive', () => {
    const seen = new Set(Array.from({ length: 50 }, () => generateTemporaryPassword()));
    expect(seen.size).toBe(50);
  });
  it('uses the given random source (crypto.getRandomValues)', () => {
    let calls = 0;
    const rng = <T extends ArrayBufferView | null>(a: T): T => { calls++; return crypto.getRandomValues(a as never) as T; };
    expect(ok(generateTemporaryPassword(20, rng))).toBe(true);
    expect(calls).toBeGreaterThan(0);
  });
});
