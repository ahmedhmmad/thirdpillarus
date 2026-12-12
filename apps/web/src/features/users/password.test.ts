import { describe, expect, it, vi } from 'vitest';
import { PASSWORD_SYMBOLS, TemporaryPasswordSchema } from '@bms/shared';
import { isPolicyPassword, newTemporaryPassword } from './password';

describe('the Create user password generator', () => {
  it('always meets the pool policy: 12+ characters, upper and lower case, a digit and a symbol', () => {
    for (let i = 0; i < 300; i++) {
      const p = newTemporaryPassword();
      expect(p.length).toBeGreaterThanOrEqual(12);
      expect(p).toMatch(/[A-Z]/);
      expect(p).toMatch(/[a-z]/);
      expect(p).toMatch(/[0-9]/);
      expect([...p].some((c) => PASSWORD_SYMBOLS.includes(c))).toBe(true);
      expect(TemporaryPasswordSchema.safeParse(p).success).toBe(true);
      expect(isPolicyPassword(p)).toBe(true);
    }
  });

  it('draws from crypto.getRandomValues', () => {
    const spy = vi.spyOn(globalThis.crypto, 'getRandomValues');
    newTemporaryPassword();
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
  });

  it('gives a different password each time', () => {
    expect(new Set(Array.from({ length: 40 }, newTemporaryPassword)).size).toBe(40);
  });

  it('isPolicyPassword rejects what the pool would reject', () => {
    for (const weak of ['', 'Short1!', 'alllowercase1!', 'ALLUPPERCASE1!', 'NoDigitsHere!!', 'NoSymbols12345']) expect(isPolicyPassword(weak)).toBe(false);
  });
});
