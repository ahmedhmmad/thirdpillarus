import {
  Money, normalizeDigits, type AidKind, type Condition, type CurrencyCode, type FundRule, type LabelColour, type PatchProgramInput, type ProgramCategory,
  type ProgramCountrySettingsInput, type ProgramCountrySettingsView, type ProgramFrequency, type RecipientUnit, type ScheduleRule,
} from '@bms/shared';
import { toRules } from '../tags/rules-model';
import type { ProgramRow } from './program-model';

/** The page as typed: numbers and amounts are text, '' means not chosen or not set. */
export interface SettingsDraft {
  nameEn: string; nameAr: string; category: ProgramCategory | ''; active: boolean; labelColour: LabelColour; aidUnit: RecipientUnit; aidKind: AidKind;
  chooseChildren: boolean; extraCashDetails: boolean;
  frequency: ProgramFrequency; amount: string; currency: CurrencyCode; slots: string; startMonth: string; endMonth: string;
  scheduleOn: boolean; firstMonth: number; day: number; onDate: string; startTime: string; endTime: string; locationId: string; fundRule: FundRule;
  lateDays: string; daysBefore: number; addFamilies: boolean;
  partnerIds: string[]; rules: Condition[];
}

export function draftFrom(p: ProgramRow, s: ProgramCountrySettingsView, partnerIds: string[], rules: Condition[], localCurrency: CurrencyCode): SettingsDraft {
  const c = s.schedule;
  return {
    nameEn: p.nameEn, nameAr: p.nameAr, category: p.category ?? '', active: p.active, labelColour: p.labelColour ?? 'slate', aidUnit: p.aidUnit ?? 'household', aidKind: p.aidKind ?? 'cash',
    chooseChildren: p.chooseChildren ?? false, extraCashDetails: p.extraCashDetails ?? false,
    frequency: s.frequency, amount: s.amount?.amount ?? '', currency: s.amount?.currency ?? localCurrency, slots: s.slots === null ? '' : String(s.slots),
    startMonth: s.startMonth === null ? '' : String(s.startMonth), endMonth: s.endMonth === null ? '' : String(s.endMonth),
    scheduleOn: c?.active ?? false, firstMonth: c?.firstMonth ?? 1, day: c?.day ?? 1, onDate: c?.onDate ?? '', startTime: c?.startTime ?? '', endTime: c?.endTime ?? '',
    locationId: c?.locationId ?? '', fundRule: c?.fundRule ?? 'zakat_and_sadaqah', lateDays: String(c?.lateDays ?? 0), daysBefore: c?.daysBefore ?? 7, addFamilies: c?.addFamilies ?? true,
    partnerIds, rules,
  };
}

const digits = (s: string): string => normalizeDigits(s.trim());
const whole = (s: string): number | null => (/^\d{1,7}$/.test(digits(s)) ? Number(digits(s)) : null);
const slotsBad = (d: SettingsDraft): boolean => digits(d.slots) !== '' && !whole(d.slots);

/** The typed amount in the API's form ("50" gives "50.00"), null when empty, undefined when it is not an amount above zero. */
export function amountOf(d: Pick<SettingsDraft, 'amount' | 'currency'>): string | null | undefined {
  const text = digits(d.amount);
  if (text === '') return null;
  try {
    const m = Money.parse(text, d.currency);
    return m.isPositive() ? m.toString() : undefined;
  } catch {
    return undefined;
  }
}

export const sharedBody = (d: SettingsDraft): PatchProgramInput => ({
  nameEn: d.nameEn.trim(), nameAr: d.nameAr.trim(), active: d.active, labelColour: d.labelColour, aidUnit: d.aidUnit, aidKind: d.aidKind,
  chooseChildren: d.chooseChildren, extraCashDetails: d.extraCashDetails, ...(d.category ? { category: d.category } : {}),
});

/** A schedule that is off is sent as null: the server switches it off and keeps its details for the next time. */
export function countryBody(d: SettingsDraft): ProgramCountrySettingsInput {
  const amount = amountOf(d);
  return {
    frequency: d.frequency, amount: amount ? { amount, currency: d.currency } : null, slots: whole(d.slots),
    startMonth: d.startMonth ? Number(d.startMonth) : null, endMonth: d.endMonth ? Number(d.endMonth) : null,
    schedule: !d.scheduleOn ? null : {
      active: true, firstMonth: d.firstMonth, day: d.day, onDate: d.frequency === 'one_time' && d.onDate ? d.onDate : null, startTime: d.startTime || null, endTime: d.endTime || null,
      locationId: d.locationId, fundRule: d.fundRule, lateDays: whole(d.lateDays) ?? 0, daysBefore: d.daysBefore, addFamilies: d.addFamilies,
    },
  };
}

export type SettingsProblem = 'name' | 'category' | 'amount' | 'slots' | 'months' | 'scheduleAmount' | 'scheduleDate' | 'scheduleLocation' | 'scheduleClosed' | 'scheduleTime' | 'scheduleLate';

/** Why Save is refused, in the page's order, or null. `openLocations`: the ids a schedule may use, null while the list is not known. */
export function settingsProblem(d: SettingsDraft, openLocations: readonly string[] | null): SettingsProblem | null {
  if (!d.nameEn.trim() || !d.nameAr.trim()) return 'name';
  if (!d.category) return 'category';
  if (slotsBad(d)) return 'slots';
  if ((d.startMonth === '') !== (d.endMonth === '')) return 'months';
  const amount = amountOf(d);
  if (amount === undefined) return 'amount';
  if (!d.scheduleOn) return null;
  if (amount === null) return 'scheduleAmount';
  if (d.frequency === 'one_time' && !d.onDate) return 'scheduleDate';
  if (d.startTime && d.endTime && d.endTime <= d.startTime) return 'scheduleTime';
  if (!d.locationId) return 'scheduleLocation';
  if (openLocations && !openLocations.includes(d.locationId)) return 'scheduleClosed';
  const late = whole(d.lateDays);
  if (late === null || late > 90) return 'scheduleLate';
  return null;
}

export type SettingsPart = 'shared' | 'country' | 'partners' | 'rules';

/** Which requests a save makes: only the parts that differ from what is saved. A value typed wrongly counts as a change, so Save can say what is wrong. */
export function changedParts(saved: SettingsDraft, d: SettingsDraft): SettingsPart[] {
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  const mine = toRules('household', d.rules);
  const out: SettingsPart[] = [];
  if (!same(sharedBody(saved), sharedBody(d))) out.push('shared');
  if (!same(countryBody(saved), countryBody(d)) || amountOf(d) === undefined || slotsBad(d)) out.push('country');
  if (!same([...saved.partnerIds].sort(), [...d.partnerIds].sort())) out.push('partners');
  if (mine.badIndex !== null || !same(toRules('household', saved.rules).rules, mine.rules)) out.push('rules');
  return out;
}

export const scheduleRule = (d: SettingsDraft): ScheduleRule => {
  const months = d.startMonth !== '' && d.endMonth !== '';
  return { frequency: d.frequency, firstMonth: d.firstMonth, day: d.day, onDate: d.onDate || null, startMonth: months ? Number(d.startMonth) : null, endMonth: months ? Number(d.endMonth) : null };
};
