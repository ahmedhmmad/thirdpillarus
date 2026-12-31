import { ProgramCountrySettingsSchema } from '@bms/shared';
import { describe, expect, it } from 'vitest';
import { codeFrom } from './program-model';
import { amountOf, changedParts, countryBody, draftFrom, optionsOf, scheduleRule, settingsProblem, sharedBody, type SettingsDraft } from './settings-model';

const LOC = '44444444-4444-4444-8444-444444444444';
const saved = draftFrom(
  { id: 'p', code: 'p', nameEn: 'P', nameAr: 'ب', active: true, category: 'cash', labelColour: 'teal', aidUnit: 'person', aidKind: 'cash' },
  {
    countryId: 'c', frequency: 'quarterly', amount: { amount: '50.00', currency: 'USD' }, amountOptions: [], fundRule: 'zakat_only', payLocal: false,
    pay: { currency: 'USD', choices: ['50.00'], rateDate: null, rateMissing: false }, slots: 20, startMonth: 1, endMonth: 12,
    schedule: { active: true, firstMonth: 1, day: 5, onDate: null, startTime: '10:00', endTime: '13:00', locationId: LOC, fundRule: 'zakat_only', lateDays: 14, daysBefore: 7, addFamilies: true, quarterly: false, locationName: 'Office', locationActive: true, createdMonths: [] },
  }, ['m1', 'm2'], [{ field: 'tags', op: 'includes', value: 'orphan' }], 'EGP',
);
const with_ = (x: Partial<SettingsDraft>): SettingsDraft => ({ ...saved, ...x });

describe('what a save sends', () => {
  it('nothing when nothing changed, whatever way the same value is typed', () => {
    expect(changedParts(saved, saved)).toEqual([]);
    expect(changedParts(saved, with_({ amount: ' ٥٠ ', slots: '٢٠', partnerIds: ['m2', 'm1'] }))).toEqual([]);
  });
  it('only the part that changed', () => {
    expect(changedParts(saved, with_({ labelColour: 'rose' }))).toEqual(['shared']);
    expect(changedParts(saved, with_({ slots: '21' }))).toEqual(['country']);
    expect(changedParts(saved, with_({ partnerIds: [] }))).toEqual(['partners']);
    expect(changedParts(saved, with_({ rules: [] }))).toEqual(['rules']);
  });
  it('the body the API accepts; a schedule switched off is null', () => {
    expect(ProgramCountrySettingsSchema.safeParse(countryBody(saved)).success).toBe(true);
    expect(countryBody(with_({ scheduleOn: false })).schedule).toBeNull();
  });
});

describe('why Save is refused', () => {
  const cases: Array<[Partial<SettingsDraft>, string | null]> = [
    [{}, null], [{ nameAr: ' ' }, 'name'], [{ category: '' }, 'category'], [{ slots: '0' }, 'slots'], [{ slots: '2.5' }, 'slots'], [{ endMonth: '' }, 'months'],
    [{ amount: '0' }, 'amount'], [{ amount: 'abc' }, 'amount'], [{ amountOptions: '100, x' }, 'options'], [{ amountOptions: '100، ١٢٥' }, null], [{ publicNameEn: 'Support' }, 'publicName'], [{ amount: '' }, 'scheduleAmount'], [{ amount: '', scheduleOn: false }, null],
    [{ frequency: 'one_time' }, 'scheduleDate'], [{ endTime: '09:00' }, 'scheduleTime'], [{ locationId: '' }, 'scheduleLocation'], [{ lateDays: '91' }, 'scheduleLate'], [{ lateDays: '' }, 'scheduleLate'],
  ];
  it.each(cases)('%j: %s', (change, want) => expect(settingsProblem(with_(change), [LOC])).toBe(want));
  it('a closed location cannot be scheduled', () => {
    expect(settingsProblem(saved, [])).toBe('scheduleClosed');
    expect(settingsProblem(saved, null)).toBeNull(); // the list is not known: the server decides
  });
  it('whatever passes here passes the API schema', () => {
    for (const [change, want] of cases) if (want === null) expect(ProgramCountrySettingsSchema.safeParse(countryBody(with_(change))).success).toBe(true);
  });
});

it('amounts: Arabic digits, empty and wrong', () => {
  expect(amountOf({ amount: '١٢٫٥', currency: 'USD' })).toBe('12.50');
  expect(amountOf({ amount: '', currency: 'USD' })).toBeNull();
  expect(amountOf({ amount: '-3', currency: 'USD' })).toBeUndefined();
});

it('preset amounts: commas of both languages, each amount once', () => {
  expect(optionsOf({ amountOptions: '100, ١٢٥، 100,', currency: 'USD' })).toEqual(['100.00', '125.00']);
  expect(optionsOf({ amountOptions: '', currency: 'USD' })).toEqual([]);
  expect(optionsOf({ amountOptions: '1,000', currency: 'USD' })).toBeUndefined(); // not one amount and nothing
  expect(changedParts(saved, with_({ amountOptions: '100' }))).toEqual(['country']);
});

it('one fund source for the program and its schedule, and "every 3 months" only where the program allows both', () => {
  expect(countryBody(with_({ fundRule: 'sadaqah_only' }))).toMatchObject({ fundRule: 'sadaqah_only', schedule: { fundRule: 'sadaqah_only' } });
  expect(countryBody(with_({ quarterly: true })).schedule).toMatchObject({ quarterly: false });
  const both = with_({ frequency: 'monthly_or_quarterly', quarterly: true });
  expect(countryBody(both).schedule).toMatchObject({ quarterly: true });
  expect(scheduleRule(both).quarterly).toBe(true);
});

it('the name families see: both languages or none', () => {
  expect(sharedBody(saved)).toMatchObject({ status: 'active', publicNameEn: null, publicNameAr: null });
  expect(sharedBody(with_({ publicNameEn: ' Monthly support ', publicNameAr: 'دعم شهري' }))).toMatchObject({ publicNameEn: 'Monthly support', publicNameAr: 'دعم شهري' });
});

it('a code is suggested from the English name', () => {
  expect(codeFrom('Ramadan Cash for Widows – Partners 2027')).toBe('ramadan_cash_for_widows_partners_2027');
  expect(codeFrom('برنامج')).toBe('');
});
