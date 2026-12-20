import { describe, expect, it } from 'vitest';
import { smsSegments } from './segments';

describe('smsSegments (plan call 10)', () => {
  it('GSM-7: 160 in one, then 153 each; an extended character counts two', () => {
    expect(smsSegments('a'.repeat(160))).toBe(1);
    expect(smsSegments('a'.repeat(161))).toBe(2);
    expect(smsSegments('a'.repeat(306))).toBe(2);
    expect(smsSegments('a'.repeat(307))).toBe(3);
    expect(smsSegments('€'.repeat(80))).toBe(1);
    expect(smsSegments('€'.repeat(81))).toBe(2);
  });
  it('UCS-2 (Arabic): 70 in one, then 67 each; 700 Arabic characters are 11', () => {
    expect(smsSegments('ب'.repeat(70))).toBe(1);
    expect(smsSegments('ب'.repeat(71))).toBe(2);
    expect(smsSegments('ب'.repeat(700))).toBe(11);
  });
  it('an empty text is one segment', () => expect(smsSegments('')).toBe(1));
});
