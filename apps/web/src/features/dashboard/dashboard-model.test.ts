import { zeroFigures, stripDistinct, type DashboardFigures, type DashboardResponse } from '@bms/shared';
import { describe, expect, it } from 'vitest';
import {
  asOfText, averageText, grossReversed, percentText, periodProblem, rangeInfo, readPeriod, usdText, writePeriod,
} from './dashboard-model';

const figures = (over: (f: DashboardFigures) => void = () => {}): DashboardFigures => {
  const f = stripDistinct(zeroFigures());
  over(f);
  return f;
};

describe('percentText', () => {
  it('uses approved / (approved + waiting list + denied)', () => {
    const f = figures((x) => { x.period.applications.approved = 46; x.period.applications.waitingList = 14; x.period.applications.denied = 40; x.period.applications.received = 500; });
    expect(percentText(46, f.period.applications, 'en')).toBe('46%');
    expect(percentText(14, f.period.applications, 'en')).toBe('14%');
  });
  it('shows a dash with no decisions', () => {
    expect(percentText(0, figures().period.applications, 'en')).toBe('—');
  });
});

describe('asOfText', () => {
  it('reads the instant in the given zone (the browser zone by default)', () => {
    expect(asOfText('2026-12-12T10:05:00Z', 'en', 'UTC')).toBe('Dec 12, 2026, 10:05 AM');
    expect(asOfText('2026-12-12T22:05:00Z', 'en', 'Asia/Gaza')).toBe('Dec 13, 2026, 12:05 AM');
  });
  it('uses Latin digits in Arabic', () => {
    expect(asOfText('2026-12-12T10:05:00Z', 'ar', 'UTC')).toMatch(/^[^٠-٩]*$/);
  });
});

describe('usdText', () => {
  it('shows whole dollars with an approximate sign', () => {
    expect(usdText('8642000', 'en')).toBe('≈ $86,420');
  });
  it('shows a negative net with a minus sign, not NaN', () => {
    expect(usdText('-125000', 'en')).toBe('≈ -$1,250');
    expect(usdText('-125000', 'en')).not.toMatch(/NaN/);
  });
  it('no approximate sign when asked (gross, reversed)', () => {
    expect(usdText('1000000', 'en', false)).toBe('$10,000');
  });
  it('rounds half up in magnitude', () => {
    expect(usdText('150', 'en')).toBe('≈ $2');
    expect(usdText('149', 'en')).toBe('≈ $1');
  });
});

describe('grossReversed', () => {
  it('is null unless something was reversed', () => {
    expect(grossReversed(figures().period.assistance, 'en')).toBeNull();
  });
  it('gives the gross and reversed texts when reversedUsdMinor > 0', () => {
    const f = figures((x) => { x.period.assistance.grossUsdMinor = '9000000'; x.period.assistance.reversedUsdMinor = '358000'; });
    expect(grossReversed(f.period.assistance, 'en')).toEqual({ gross: '$90,000', reversed: '$3,580' });
  });
});

describe('averageText', () => {
  it('one decimal, dash for none', () => {
    expect(averageText(86_400 * 3 * 5 + 43_200 * 5, 5, 'en')).toBe('3.5');
    expect(averageText(0, 0, 'en')).toBeNull();
  });
});

const country = (name: string, from: string, to: string) => ({
  countryId: '11111111-1111-4111-8111-111111111111', code: 'EG', name, currency: 'EGP', timeZone: 'Africa/Cairo', from, to,
  asOf: '2026-12-12T10:00:00Z', snapshotVersion: null, figures: figures(),
});
const resp = (sameRange: boolean, countries: ReturnType<typeof country>[]): DashboardResponse => ({
  countries, combined: { asOf: '2026-12-12T10:00:00Z', sameRange, figures: figures() }, stale: false,
});

describe('rangeInfo', () => {
  it('one range text when all countries share it', () => {
    const r = rangeInfo(resp(true, [country('Egypt', '2026-12-01', '2026-12-12'), country('Gaza', '2026-12-01', '2026-12-12')]), 'en');
    expect(r.same).toBe(true);
    expect(r.text).toBe('Dec 1, 2026 – Dec 12, 2026');
    expect(r.perCountry).toEqual([]);
  });
  it('sameRange false lists each country with its own range', () => {
    const r = rangeInfo(resp(false, [country('Egypt', '2026-12-01', '2026-12-12'), country('Gaza', '2026-12-01', '2026-12-11')]), 'en');
    expect(r.same).toBe(false);
    expect(r.perCountry).toEqual([
      { name: 'Egypt', range: 'Dec 1, 2026 – Dec 12, 2026' },
      { name: 'Gaza', range: 'Dec 1, 2026 – Dec 11, 2026' },
    ]);
  });
});

describe('period in the URL', () => {
  it('defaults to month and reads a standard period', () => {
    expect(readPeriod(new URLSearchParams(''))).toEqual({ kind: 'month' });
    expect(readPeriod(new URLSearchParams('period=quarter'))).toEqual({ kind: 'quarter' });
    expect(readPeriod(new URLSearchParams('period=bogus'))).toEqual({ kind: 'month' });
  });
  it('reads from and to as a custom range', () => {
    expect(readPeriod(new URLSearchParams('from=2026-11-01&to=2026-11-30'))).toEqual({ kind: 'custom', from: '2026-11-01', to: '2026-11-30' });
  });
  it('writes a standard period and drops the dates, or a custom range and drops the period', () => {
    const a = writePeriod(new URLSearchParams('from=2026-11-01&to=2026-11-30&x=1'), { kind: 'd30' });
    expect(a.get('period')).toBe('d30');
    expect(a.has('from')).toBe(false);
    expect(a.get('x')).toBe('1');
    const b = writePeriod(new URLSearchParams('period=d30'), { kind: 'custom', from: '2026-11-01', to: '2026-11-30' });
    expect(b.has('period')).toBe(false);
    expect(b.get('from')).toBe('2026-11-01');
  });
});

describe('periodProblem', () => {
  it('flags from after to, and more than 366 days', () => {
    expect(periodProblem({ kind: 'custom', from: '2026-11-30', to: '2026-11-01' })).toEqual({ code: 'period_invalid', params: { maxDays: '366' } });
    expect(periodProblem({ kind: 'custom', from: '2025-01-01', to: '2026-11-01' })).toEqual({ code: 'period_invalid', params: { maxDays: '366' } });
  });
  it('accepts a good range, a standard period, and an unfinished custom range', () => {
    expect(periodProblem({ kind: 'custom', from: '2026-11-01', to: '2026-11-30' })).toBeNull();
    expect(periodProblem({ kind: 'month' })).toBeNull();
    expect(periodProblem({ kind: 'custom', from: '', to: '' })).toBeNull();
  });
});
