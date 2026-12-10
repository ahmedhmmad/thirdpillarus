import { describe, expect, it } from 'vitest';
import { roundDecimal } from './Rates';

describe('roundDecimal', () => {
  it('rounds half up on strings', () => {
    expect(roundDecimal('80.0000000000', 2)).toBe('80.00');
    expect(roundDecimal('0.005', 2)).toBe('0.01');
    expect(roundDecimal('0.004', 2)).toBe('0.00');
    expect(roundDecimal('9.999', 2)).toBe('10.00');
    expect(roundDecimal('12', 2)).toBe('12.00');
  });
});
