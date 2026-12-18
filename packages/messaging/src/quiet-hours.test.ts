import { describe, expect, it } from 'vitest';
import { nextLocalTime, quietUntil } from './quiet-hours';

const local = (d: Date, tz: string): string =>
  new Intl.DateTimeFormat('en-GB', { timeZone: tz, hourCycle: 'h23', hour: '2-digit', minute: '2-digit' }).format(d);

describe('quietUntil', () => {
  it('22:00 Asia/Gaza -> next 07:00 local', () => {
    // Gaza is UTC+2 in winter: 22:00 local = 20:00Z, 07:00 local next day = 05:00Z.
    expect(quietUntil(new Date('2026-12-17T20:00:00Z'), 'Asia/Gaza', '22:00', '07:00')?.toISOString()).toBe('2026-12-18T05:00:00.000Z');
  });

  it('after midnight the end is the same local day', () => {
    expect(quietUntil(new Date('2026-12-18T00:30:00Z'), 'Asia/Gaza', '22:00', '07:00')?.toISOString()).toBe('2026-12-18T05:00:00.000Z');
  });

  it('outside the window is null, and the end instant itself is outside', () => {
    expect(quietUntil(new Date('2026-12-17T10:00:00Z'), 'Asia/Gaza', '22:00', '07:00')).toBeNull();
    expect(quietUntil(new Date('2026-12-18T05:00:00Z'), 'Asia/Gaza', '22:00', '07:00')).toBeNull();
  });

  it('works across the DST change date (Europe/Berlin 2026-03-29, clocks go forward at 02:00)', () => {
    // 22:00 CET on the 28th is 21:00Z; the next 07:00 is CEST (+2) = 05:00Z, eight hours after the window started, not nine.
    expect(quietUntil(new Date('2026-03-28T21:00:00Z'), 'Europe/Berlin', '22:00', '07:00')?.toISOString()).toBe('2026-03-29T05:00:00.000Z');
    // Autumn: 2026-10-25, clocks go back; 22:00 CEST on the 24th = 20:00Z; 07:00 CET = 06:00Z.
    expect(quietUntil(new Date('2026-10-24T20:00:00Z'), 'Europe/Berlin', '22:00', '07:00')?.toISOString()).toBe('2026-10-25T06:00:00.000Z');
  });

  it('Asia/Gaza: through the whole of 2026 (its own clock changes included) the answer reads 07:00 local, within 10 hours', () => {
    for (let t = Date.UTC(2026, 0, 1, 20); t < Date.UTC(2027, 0, 1); t += 3 * 3600_000) {
      const now = new Date(t);
      const end = quietUntil(now, 'Asia/Gaza', '22:00', '07:00');
      if (end === null) continue;
      expect(local(end, 'Asia/Gaza')).toBe('07:00');
      expect(end.getTime()).toBeGreaterThan(t);
      expect(end.getTime() - t).toBeLessThanOrEqual(10 * 3600_000);
    }
  });

  it('a window that does not cross midnight', () => {
    expect(quietUntil(new Date('2026-12-17T11:30:00Z'), 'UTC', '10:00', '12:00')?.toISOString()).toBe('2026-12-17T12:00:00.000Z');
    expect(quietUntil(new Date('2026-12-17T12:00:00Z'), 'UTC', '10:00', '12:00')).toBeNull();
  });

  it('refuses a malformed time', () => {
    expect(() => quietUntil(new Date(), 'UTC', '25:00', '07:00')).toThrow(/HH:MM/);
  });
});

describe('nextLocalTime', () => {
  it('before the time: the same local day', () => {
    // 07:00Z = 09:00 local in Gaza (UTC+2); the next 09:00 local after 06:00 local is 07:00Z the same day.
    expect(nextLocalTime(new Date('2026-12-18T04:00:00Z'), 'Asia/Gaza', '09:00').toISOString()).toBe('2026-12-18T07:00:00.000Z');
  });
  it('at or after the time: the next local day', () => {
    expect(nextLocalTime(new Date('2026-12-18T07:00:00Z'), 'Asia/Gaza', '09:00').toISOString()).toBe('2026-12-19T07:00:00.000Z');
    expect(nextLocalTime(new Date('2026-12-18T20:00:00Z'), 'Asia/Gaza', '09:00').toISOString()).toBe('2026-12-19T07:00:00.000Z');
  });
});
