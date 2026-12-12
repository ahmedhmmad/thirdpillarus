import { z } from 'zod';

/** The Cognito user pool password policy (infra/lib/identity-stack.ts). Keep the two in step. */
export const PASSWORD_POLICY = { minLength: 12, requireDigits: true, requireLowercase: true, requireUppercase: true, requireSymbols: true } as const;
/** Cognito's maximum password length. */
export const PASSWORD_MAX_LENGTH = 256;
/** The special characters Cognito counts as symbols. */
export const COGNITO_SYMBOLS = `^$*.[]{}()?"!@#%&/\\,><':;|_~\`=+-`;
/** The symbols the generator uses: a subset that is easy to read out and to paste. */
export const PASSWORD_SYMBOLS = '!@#$%^&*-_=+?';

const escape = (s: string) => s.replace(/[\\^$.*+?()[\]{}|/-]/g, '\\$&');
const SYMBOL_RE = new RegExp(`[${escape(COGNITO_SYMBOLS)}]`);

/** A temporary password the pool will accept. Messages never contain the value. */
export const TemporaryPasswordSchema = z
  .string()
  .min(PASSWORD_POLICY.minLength, 'too_short')
  .max(PASSWORD_MAX_LENGTH, 'too_long')
  .refine((p) => p === p.trim(), 'leading_or_trailing_space')
  .refine((p) => /[A-Z]/.test(p), 'needs_uppercase')
  .refine((p) => /[a-z]/.test(p), 'needs_lowercase')
  .refine((p) => /[0-9]/.test(p), 'needs_digit')
  .refine((p) => SYMBOL_RE.test(p), 'needs_symbol');

const UPPER = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
const LOWER = 'abcdefghijkmnopqrstuvwxyz';
const DIGITS = '23456789';
const ALL = UPPER + LOWER + DIGITS + PASSWORD_SYMBOLS;

type RandomValues = <T extends ArrayBufferView | null>(array: T) => T;

/** Uniform integer in [0, n) by rejection sampling (no modulo bias). */
function randomInt(n: number, rng: RandomValues): number {
  const limit = Math.floor(0x1_0000_0000 / n) * n;
  const buf = new Uint32Array(1);
  for (;;) {
    rng(buf);
    if (buf[0]! < limit) return buf[0]! % n;
  }
}

/**
 * A strong policy-compliant temporary password from crypto.getRandomValues: one character of each
 * required class, the rest from all of them, shuffled. Ambiguous letters and digits (O/0, l/1, I) are left out.
 */
export function generateTemporaryPassword(length = 16, rng: RandomValues = (a) => globalThis.crypto.getRandomValues(a as never) as never): string {
  const len = Math.max(length, PASSWORD_POLICY.minLength);
  const pick = (set: string) => set[randomInt(set.length, rng)]!;
  const chars = [pick(UPPER), pick(LOWER), pick(DIGITS), pick(PASSWORD_SYMBOLS)];
  while (chars.length < len) chars.push(pick(ALL));
  for (let i = chars.length - 1; i > 0; i--) {
    const j = randomInt(i + 1, rng);
    [chars[i], chars[j]] = [chars[j]!, chars[i]!];
  }
  return chars.join('');
}
