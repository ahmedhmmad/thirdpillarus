import { describe, expect, it } from 'vitest';
import { nextMorning } from './next-morning';

const at = (iso: string) => nextMorning(new Date(iso), 'Africa/Cairo').toISOString();

describe('nextMorning (call 3)', () => {
  // Cairo is UTC+2 in December
  it('08:40 local -> 09:00 the next day', () => expect(at('2026-12-20T06:40:00Z')).toBe('2026-12-21T07:00:00.000Z'));
  it('23:00 local -> 09:00 the next day', () => expect(at('2026-12-20T21:00:00Z')).toBe('2026-12-21T07:00:00.000Z'));
  it('02:00 local -> 09:00 the same day', () => expect(at('2026-12-20T00:00:00Z')).toBe('2026-12-20T07:00:00.000Z'));
  it('07:00 local -> next day; 06:59 -> same day', () => {
    expect(at('2026-12-20T05:00:00Z')).toBe('2026-12-21T07:00:00.000Z');
    expect(at('2026-12-20T04:59:00Z')).toBe('2026-12-20T07:00:00.000Z');
  });
  it('a daylight-saving change day: clocks go forward at 00:00 on 2026-04-24, so 09:00 that day is UTC+3', () => {
    expect(at('2026-04-23T23:30:00Z')).toBe('2026-04-24T06:00:00.000Z'); // 02:30 local, already summer time
    expect(at('2026-04-23T10:00:00Z')).toBe('2026-04-24T06:00:00.000Z'); // 12:00 local the day before
  });
});
