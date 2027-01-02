import { z } from 'zod';
import { CURRENCY_CODES } from '../currencies';
import { MoneySchema } from '../money';
import { uuidSchema } from './common';
import { AID_KINDS, FUND_RULES, RECIPIENT_UNITS, type AidKind, type FundRule, type RecipientUnit } from './distributions';
import { IsoDateSchema } from './families';

/** EligibilityRules.dc.html's lists, as stable codes (0092 checks the same values). */
export const PROGRAM_CATEGORIES = ['cash', 'sponsorship', 'housing', 'medical', 'food', 'education', 'events'] as const;
export const LABEL_COLOURS = ['plum', 'teal', 'blue', 'rose', 'green', 'navy', 'amber', 'slate'] as const;
export const PROGRAM_FREQUENCIES = ['one_time', 'monthly', 'quarterly', 'monthly_or_quarterly', 'every_six_months', 'yearly'] as const;
export type ProgramCategory = (typeof PROGRAM_CATEGORIES)[number];
export type LabelColour = (typeof LABEL_COLOURS)[number];
export type ProgramFrequency = (typeof PROGRAM_FREQUENCIES)[number];

/** Draft: being prepared. Archived: no longer run. Only an active program is offered, suggested or scheduled. */
export const PROGRAM_STATUSES = ['draft', 'active', 'archived'] as const;
export type ProgramStatus = (typeof PROGRAM_STATUSES)[number];

/** What a distribution of the program pays: amounts in the currency it is paid in, the first one suggested. */
export interface ProgramPay {
  currency: (typeof CURRENCY_CODES)[number];
  /** Empty: set per distribution, or no confirmed rate (`rateMissing`). "Monthly or quarterly" gives one month and three months. */
  choices: string[];
  /** Set when the amounts were converted from US dollars: the date of the rate Finance confirmed. */
  rateDate: string | null;
  rateMissing: boolean;
}

/** How a program runs in one country. `amount` null: set per distribution, or picked from `amountOptions`. `slots` null: variable. */
export interface ProgramCountrySettings {
  countryId: string;
  frequency: ProgramFrequency;
  amount: { amount: string; currency: (typeof CURRENCY_CODES)[number] } | null;
  /** Preset amounts staff pick from for each family, or enter another. In one currency, the amount's when there is one. */
  amountOptions: Array<{ amount: string; currency: (typeof CURRENCY_CODES)[number] }>;
  /** The fund a new distribution, and the schedule, uses. */
  fundRule: FundRule;
  /** Amounts are set in US dollars and paid in the country's currency at the confirmed rate. */
  payLocal: boolean;
  pay: ProgramPay;
  slots: number | null;
  startMonth: number | null;
  endMonth: number | null;
}

const month = z.number().int().min(1).max(12);
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'time must be HH:MM');

/** The distribution schedule of a program in one country. The nightly job creates each one as Pending; it never sends a message. */
export const DistributionScheduleSchema = z.object({
  active: z.boolean(),
  /** First month of the cycle (for a frequency longer than a month). */
  firstMonth: month.default(1),
  /** A day the month does not have is its last day. */
  day: z.number().int().min(1).max(31).default(1),
  /** The date of a one-time program. */
  onDate: IsoDateSchema.nullable().default(null),
  startTime: time.nullable().default(null),
  endTime: time.nullable().default(null),
  locationId: uuidSchema,
  fundRule: z.enum(FUND_RULES),
  lateDays: z.number().int().min(0).max(90).default(0),
  daysBefore: z.number().int().min(1).max(60).default(7),
  addFamilies: z.boolean().default(true),
  /** A "monthly or quarterly" program: every 3 months, with three months' amount. */
  quarterly: z.boolean().default(false),
}).strict().refine((s) => !s.startTime || !s.endTime || s.endTime > s.startTime, { message: 'the end time must be after the start time', path: ['endTime'] });
export type DistributionScheduleInput = z.output<typeof DistributionScheduleSchema>;

/** PUT /api/programs/:id/countries/:countryId/settings: replaces the settings of one program in one country; no other country changes. */
export const ProgramCountrySettingsSchema = z.object({
  frequency: z.enum(PROGRAM_FREQUENCIES),
  amount: MoneySchema.nullable(),
  slots: z.number().int().min(1).max(1_000_000).nullable(),
  startMonth: month.nullable(),
  endMonth: month.nullable(),
  schedule: DistributionScheduleSchema.nullable(),
  /** Left out: kept as they are. */
  amountOptions: z.array(MoneySchema).max(12).optional(),
  fundRule: z.enum(FUND_RULES).optional(),
  payLocal: z.boolean().optional(),
}).strict()
  .refine((v) => new Set([...(v.amount ? [v.amount] : []), ...(v.amountOptions ?? [])].map((m) => m.currency)).size <= 1, { message: 'the amount and the preset amounts use one currency', path: ['amountOptions'] })
  .refine((v) => !v.payLocal || [...(v.amount ? [v.amount] : []), ...(v.amountOptions ?? [])].every((m) => m.currency === 'USD'), { message: 'amounts paid in local currency are set in US dollars', path: ['payLocal'] })
  .refine((v) => (v.startMonth === null) === (v.endMonth === null), { message: 'give both the start and the end month, or neither', path: ['endMonth'] })
  .refine((v) => !v.schedule?.active || v.amount !== null, { message: 'an active schedule needs an amount', path: ['amount'] })
  .refine((v) => !v.schedule?.active || v.frequency !== 'one_time' || v.schedule.onDate !== null, { message: 'a one-time schedule needs its date', path: ['schedule', 'onDate'] });
export type ProgramCountrySettingsInput = z.output<typeof ProgramCountrySettingsSchema>;

/** GET of the same path. `lastRun`: what the nightly job last did for this schedule. */
export interface ProgramCountrySettingsView extends ProgramCountrySettings {
  /** `createdMonths` (YYYY-MM, this month on): months that already have their distribution, even one cancelled since. They get no other. */
  schedule: (DistributionScheduleInput & { locationName: string; locationActive: boolean; createdMonths: string[] }) | null;
}

export interface ProgramSharedSettings { category: ProgramCategory | null; labelColour: LabelColour; aidUnit: RecipientUnit; aidKind: AidKind }
export const PROGRAM_SHARED_FIELDS = {
  category: z.enum(PROGRAM_CATEGORIES),
  labelColour: z.enum(LABEL_COLOURS),
  aidUnit: z.enum(RECIPIENT_UNITS),
  aidKind: z.enum(AID_KINDS),
};
export type { FundRule };

const EVERY: Record<Exclude<ProgramFrequency, 'one_time' | 'monthly_or_quarterly'>, number> = { monthly: 1, quarterly: 3, every_six_months: 6, yearly: 12 };

export interface ScheduleRule {
  frequency: ProgramFrequency;
  firstMonth: number;
  day: number;
  onDate: string | null;
  startMonth: number | null;
  endMonth: number | null;
  /** Which of the two a "monthly or quarterly" program runs; read for no other frequency. */
  quarterly?: boolean;
}

const pad = (n: number) => String(n).padStart(2, '0');
const inRun = (m: number, start: number | null, end: number | null) =>
  start === null || end === null ? true : start <= end ? m >= start && m <= end : m >= start || m <= end;

/**
 * The next `count` distribution dates (YYYY-MM-DD) on or after `from`: the settings page's "Next distributions" and the nightly job
 * read the same list. A cycle starts at `firstMonth`; months outside the program's run are skipped; day 31 in a short month is its last day.
 */
export function scheduleDates(s: ScheduleRule, from: string, count: number): string[] {
  if (s.frequency === 'one_time') return s.onDate !== null && s.onDate >= from ? [s.onDate] : [];
  const step = EVERY[s.frequency === 'monthly_or_quarterly' ? (s.quarterly ? 'quarterly' : 'monthly') : s.frequency];
  const out: string[] = [];
  let year = Number(from.slice(0, 4));
  let m = Number(from.slice(5, 7));
  // two years hold at least one month of every cycle, so the walk ends even when no cycle month is in the run
  for (let i = 0; i < 24 * Math.max(count, 1) && out.length < count; i += 1) {
    if ((m - s.firstMonth + 12) % step === 0 && inRun(m, s.startMonth, s.endMonth)) {
      const last = new Date(Date.UTC(year, m, 0)).getUTCDate();
      const date = `${year}-${pad(m)}-${pad(Math.min(s.day, last))}`;
      if (date >= from) out.push(date);
    }
    m += 1;
    if (m > 12) { m = 1; year += 1; }
  }
  return out;
}

const DAY_MS = 86_400_000;
const addDays = (iso: string, n: number): string => new Date(Date.parse(`${iso}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);

/** The day of the job's next run (daily 03:30 UTC, already past midnight in every country served): the first date a schedule saved now can create. */
export const nextRunDay = (nowMs: number): string => new Date(nowMs + 20.5 * 3_600_000).toISOString().slice(0, 10);

/** The dates whose distribution is due to exist by `today`: not past, and no more than `daysBefore` days ahead. */
export function scheduleDue(s: ScheduleRule & { daysBefore: number }, today: string): string[] {
  const until = addDays(today, s.daysBefore);
  return scheduleDates(s, today, 3).filter((d) => d <= until);
}

/** "Orphan Sponsorship – January 2027": the title suggested in the form, and given by the schedule. */
export function distributionTitle(programName: string, date: string, lang: string): string {
  if (!programName) return '';
  const month = new Intl.DateTimeFormat(lang === 'ar' ? 'ar-u-nu-latn' : 'en', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${date}T12:00:00Z`));
  return `${programName} – ${month}`;
}
