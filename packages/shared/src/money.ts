import { z } from 'zod';
import { CURRENCY_CODES, CURRENCY_DIGITS, type CurrencyCode } from './currencies';

export class MoneyParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MoneyParseError';
  }
}

export class CurrencyMismatchError extends Error {
  constructor(a: CurrencyCode, b: CurrencyCode) {
    super(`Currency mismatch: ${a} vs ${b}`);
    this.name = 'CurrencyMismatchError';
  }
}

const AMOUNT_RE = /^(-)?(\d+)(?:\.(\d+))?$/;
const RATE_RE = /^(\d+)(?:\.(\d+))?$/;
const RATE_SCALE = 10;

export class Money {
  private constructor(
    readonly minor: bigint,
    readonly currency: CurrencyCode,
  ) {}

  static fromMinor(minor: bigint, currency: CurrencyCode): Money {
    return new Money(minor, currency);
  }

  /** Parses ASCII decimal text such as "12.345" or "-0.05". Use normalizeDigits first for Arabic input. */
  static parse(text: string, currency: CurrencyCode): Money {
    const m = AMOUNT_RE.exec(text);
    if (!m) throw new MoneyParseError(`Invalid money amount: ${JSON.stringify(text)}`);
    const digits = CURRENCY_DIGITS[currency];
    const frac = m[3] ?? '';
    if (frac.length > digits) {
      throw new MoneyParseError(`Invalid money amount ${JSON.stringify(text)}: too many decimals for ${currency} (max ${digits})`);
    }
    const abs = BigInt(m[2]! + frac.padEnd(digits, '0'));
    return new Money(m[1] && abs !== 0n ? -abs : abs, currency);
  }

  toString(): string {
    const digits = CURRENCY_DIGITS[this.currency];
    const neg = this.minor < 0n;
    const s = (neg ? -this.minor : this.minor).toString().padStart(digits + 1, '0');
    return `${neg ? '-' : ''}${s.slice(0, -digits)}.${s.slice(-digits)}`;
  }

  add(other: Money): Money {
    if (other.currency !== this.currency) throw new CurrencyMismatchError(this.currency, other.currency);
    return new Money(this.minor + other.minor, this.currency);
  }

  sub(other: Money): Money {
    if (other.currency !== this.currency) throw new CurrencyMismatchError(this.currency, other.currency);
    return new Money(this.minor - other.minor, this.currency);
  }

  negate(): Money {
    return new Money(-this.minor, this.currency);
  }

  isPositive(): boolean {
    return this.minor > 0n;
  }
}

/** Converts to USD cents using a numeric(20,10) rate given as text; rounds half to even. */
export function toUsdMinor(m: Money, usdPerUnit: string): bigint {
  const r = RATE_RE.exec(usdPerUnit);
  if (!r || (r[2]?.length ?? 0) > RATE_SCALE) throw new Error(`Invalid rate: ${JSON.stringify(usdPerUnit)}`);
  const rate = BigInt(r[1]! + (r[2] ?? '').padEnd(RATE_SCALE, '0'));
  // minor (scale d) * rate (scale 10) has scale d + 10; target scale is 2.
  const divisor = 10n ** BigInt(CURRENCY_DIGITS[m.currency] + RATE_SCALE - 2);
  const neg = m.minor < 0n;
  const product = (neg ? -m.minor : m.minor) * rate;
  let q = product / divisor;
  const rem = product % divisor;
  const twice = rem * 2n;
  if (twice > divisor || (twice === divisor && q % 2n === 1n)) q += 1n;
  return neg ? -q : q;
}

export const MoneySchema = z
  .object({
    amount: z.string(),
    currency: z.enum(CURRENCY_CODES),
  })
  .superRefine((v, ctx) => {
    try {
      Money.parse(v.amount, v.currency);
    } catch (e) {
      ctx.addIssue({ code: 'custom', path: ['amount'], message: (e as Error).message });
    }
  });
