import { describe, expect, it } from 'vitest';
import { feedFxUsdPerUnit, feedMetalUsdPerGram, metalToUsdPerGram24k } from './metals';

describe('metals', () => {
  it('converts feed ounces-per-USD to USD per gram', () => {
    expect(feedMetalUsdPerGram('0.0005')).toBe('64.3014931373');
  });
  it('converts local karat price to 24k USD per gram', () => {
    expect(metalToUsdPerGram24k({ price: '3200', currency: 'EGP', unit: 'gram', karat: 21, usdPerUnit: '0.0200000000' })).toBe('73.1428571429');
  });
  it('converts USD troy ounce', () => {
    expect(metalToUsdPerGram24k({ price: '2000', currency: 'USD', unit: 'troy_ounce', karat: 24 })).toBe('64.3014931373');
  });
  it('rejects missing rate and bad input', () => {
    expect(() => metalToUsdPerGram24k({ price: '1', currency: 'EGP', unit: 'gram', karat: 24 })).toThrow();
    expect(() => feedMetalUsdPerGram('0')).toThrow();
    expect(() => feedMetalUsdPerGram('1e3')).toThrow();
  });
});

describe('feedFxUsdPerUnit', () => {
  it('is 1 / x to 10 dp', () => {
    expect(feedFxUsdPerUnit('50')).toBe('0.0200000000');
    expect(feedFxUsdPerUnit('3.6')).toBe('0.2777777778');
    expect(() => feedFxUsdPerUnit('0')).toThrow();
  });
});
