import { nextRunDay } from './program-settings';
import { describe, expect, it } from 'vitest';
import { distributionTitle, ProgramCountrySettingsSchema, scheduleDates, scheduleDue, type ScheduleRule } from './program-settings';

const rule = (o: Partial<ScheduleRule> = {}): ScheduleRule => ({ frequency: 'monthly', firstMonth: 1, day: 5, onDate: null, startMonth: null, endMonth: null, ...o });

describe('scheduleDates', () => {
  it('lists the mockup: every 3 months from January on day 5', () => {
    expect(scheduleDates(rule({ frequency: 'quarterly' }), '2026-12-22', 4)).toEqual(['2027-01-05', '2027-04-05', '2027-07-05', '2027-10-05']);
  });
  it('day 31 in a short month is its last day, leap years included', () => {
    expect(scheduleDates(rule({ day: 31 }), '2028-01-31', 4)).toEqual(['2028-01-31', '2028-02-29', '2028-03-31', '2028-04-30']);
    expect(scheduleDates(rule({ day: 30 }), '2027-02-01', 1)).toEqual(['2027-02-28']);
  });
  it('a date already past this month moves to the next cycle; today still counts', () => {
    expect(scheduleDates(rule(), '2027-03-06', 1)).toEqual(['2027-04-05']);
    expect(scheduleDates(rule(), '2027-03-05', 1)).toEqual(['2027-03-05']);
  });
  it('cycles start at the first month, whichever month it is now', () => {
    expect(scheduleDates(rule({ frequency: 'quarterly', firstMonth: 2 }), '2027-01-01', 3)).toEqual(['2027-02-05', '2027-05-05', '2027-08-05']);
    expect(scheduleDates(rule({ frequency: 'every_six_months', firstMonth: 9 }), '2027-01-01', 2)).toEqual(['2027-03-05', '2027-09-05']);
    expect(scheduleDates(rule({ frequency: 'yearly', firstMonth: 3 }), '2027-04-01', 2)).toEqual(['2028-03-05', '2029-03-05']);
  });
  it('months outside the run are skipped, also over the new year; a run no cycle month falls in gives none', () => {
    expect(scheduleDates(rule({ startMonth: 11, endMonth: 1 }), '2027-01-01', 3)).toEqual(['2027-01-05', '2027-11-05', '2027-12-05']);
    expect(scheduleDates(rule({ frequency: 'yearly', firstMonth: 3, startMonth: 6, endMonth: 8 }), '2027-01-01', 4)).toEqual([]);
  });
  it('one time is its own date, until it is past', () => {
    expect(scheduleDates(rule({ frequency: 'one_time', onDate: '2027-03-15' }), '2027-03-15', 4)).toEqual(['2027-03-15']);
    expect(scheduleDates(rule({ frequency: 'one_time', onDate: '2027-03-15' }), '2027-03-16', 4)).toEqual([]);
    expect(scheduleDates(rule({ frequency: 'one_time' }), '2027-03-16', 4)).toEqual([]);
  });
});

describe('monthly or quarterly', () => {
  const s: ScheduleRule = { frequency: 'monthly_or_quarterly', firstMonth: 1, day: 5, onDate: null, startMonth: 1, endMonth: 12 };
  it('runs every month, or every 3 months when chosen', () => {
    expect(scheduleDates(s, '2027-01-01', 3)).toEqual(['2027-01-05', '2027-02-05', '2027-03-05']);
    expect(scheduleDates({ ...s, quarterly: true }, '2027-01-01', 3)).toEqual(['2027-01-05', '2027-04-05', '2027-07-05']);
  });
});

describe('scheduleDue', () => {
  it('is due from daysBefore days ahead up to the day itself, so a missed night is caught up', () => {
    const s = { ...rule(), daysBefore: 7 };
    expect(scheduleDue(s, '2027-01-28')).toEqual([]);
    expect(scheduleDue(s, '2027-01-29')).toEqual(['2027-02-05']);
    expect(scheduleDue(s, '2027-02-05')).toEqual(['2027-02-05']);
    expect(scheduleDue(s, '2027-02-06')).toEqual([]);
  });
});

it('titles name the program and the month in either language, with Latin digits', () => {
  expect(distributionTitle('Orphan Sponsorship', '2027-01-05', 'en')).toBe('Orphan Sponsorship – January 2027');
  expect(distributionTitle('كفالة', '2027-01-05', 'ar')).toBe('كفالة – يناير 2027');
  expect(distributionTitle('', '2027-01-05', 'en')).toBe('');
});

describe('ProgramCountrySettingsSchema', () => {
  const schedule = { active: true, locationId: '00000000-0000-4000-8000-000000000001', fundRule: 'zakat_only' };
  const base = { frequency: 'monthly', amount: { amount: '50.00', currency: 'USD' }, slots: null, startMonth: null, endMonth: null, schedule: null };
  const ok = (o: object) => ProgramCountrySettingsSchema.safeParse({ ...base, ...o }).success;
  it('needs an amount for an active schedule, a date for a one-time one, and both months or neither', () => {
    expect(ok({})).toBe(true);
    expect(ok({ schedule })).toBe(true);
    expect(ok({ schedule, amount: null })).toBe(false);
    expect(ok({ schedule: { ...schedule, active: false }, amount: null })).toBe(true);
    expect(ok({ schedule, frequency: 'one_time' })).toBe(false);
    expect(ok({ schedule: { ...schedule, onDate: '2027-03-15' }, frequency: 'one_time' })).toBe(true);
    expect(ok({ startMonth: 1 })).toBe(false);
    expect(ok({ slots: 0 })).toBe(false);
    expect(ok({ schedule: { ...schedule, startTime: '13:00', endTime: '10:00' } })).toBe(false);
  });
});

it('the next run is today until 03:30 UTC, then tomorrow', () => {
  expect(nextRunDay(Date.parse('2026-12-31T03:29:00Z'))).toBe('2026-12-31');
  expect(nextRunDay(Date.parse('2026-12-31T03:31:00Z'))).toBe('2027-01-01');
});
