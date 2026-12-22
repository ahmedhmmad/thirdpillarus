import Decimal from 'decimal.js';
import type { CurrencyCode } from './currencies';

const D = Decimal.clone({ precision: 30, rounding: Decimal.ROUND_HALF_EVEN });
const GRAMS_PER_TROY_OUNCE = '31.1034768';
const SCALE = 10;

export type MetalUnit = 'gram' | 'troy_ounce';
export type Karat = 24 | 21 | 18;

const fix = (d: Decimal): string => d.toFixed(SCALE, Decimal.ROUND_HALF_EVEN);

function parsePositive(s: string, what: string): Decimal {
  if (!/^\d+(\.\d+)?$/.test(s)) throw new Error(`Invalid ${what}: ${JSON.stringify(s)}`);
  const d = new D(s);
  if (d.isZero()) throw new Error(`Invalid ${what}: must be greater than zero`);
  return d;
}

/** Feed quotes metal as ounces-of-metal per USD; returns USD per gram (24k), 10 dp half-even: (1 / x) / 31.1034768. The one function for the daily feed (spec 7). */
export function feedMetalUsdPerGram(unitsPerUsd: string): string {
  return fix(new D(1).div(parsePositive(unitsPerUsd, 'feed value')).div(GRAMS_PER_TROY_OUNCE));
}

/** Feed quotes FX as units of currency per USD; returns USD per 1 unit, 10 dp half-even: 1 / x. */
export function feedFxUsdPerUnit(unitsPerUsd: string): string {
  return fix(new D(1).div(parsePositive(unitsPerUsd, 'feed value')));
}

/**
 * Converts a local quote to USD per gram of 24k metal.
 * usdPerUnit (USD per 1 unit of `currency`) is required unless currency is USD.
 */
export function metalToUsdPerGram24k(input: {
  price: string;
  currency: CurrencyCode | 'USD';
  unit: MetalUnit;
  karat: Karat;
  usdPerUnit?: string;
}): string {
  let v = parsePositive(input.price, 'price');
  if (input.currency !== 'USD') {
    if (input.usdPerUnit === undefined) throw new Error(`usdPerUnit is required for ${input.currency}`);
    v = v.mul(parsePositive(input.usdPerUnit, 'usdPerUnit'));
  }
  if (input.unit === 'troy_ounce') v = v.div(GRAMS_PER_TROY_OUNCE);
  v = v.mul(24).div(input.karat);
  return fix(v);
}
