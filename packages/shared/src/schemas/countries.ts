import { z } from 'zod';
import { CURRENCY_CODES } from '../currencies';
import { optionalReasonSchema, reasonSchema } from './common';
import type { MessagePurpose } from './messaging';

export const FieldPolicySchema = z.object({ hubRequired: z.boolean(), supervisorPinRequired: z.boolean() });
export function fieldPolicy(code: string, settings: Record<string, unknown>): z.output<typeof FieldPolicySchema> {
  const required = code === 'GZ' || code === 'WB';
  return {
    hubRequired: typeof settings.hubRequired === 'boolean' ? settings.hubRequired : required,
    supervisorPinRequired: typeof settings.supervisorPinRequired === 'boolean' ? settings.supervisorPinRequired : required,
  };
}

/** "+20": what a phone number typed without a country code starts with. */
const phoneCode = z.string().trim().regex(/^\+[1-9]\d{0,3}$/);

export const CountrySettingsPatchSchema = z.object({
  settings: z.record(z.string(), z.unknown()).superRefine((settings, ctx) => {
    for (const key of ['hubRequired', 'supervisorPinRequired']) {
      if (key in settings && typeof settings[key] !== 'boolean') {
        ctx.addIssue({ code: 'custom', path: [key], message: 'Expected a boolean' });
      }
    }
  }),
  /** The country's own columns. The currency is fixed once the country has a family or an amount (country_currency_fixed). */
  currency: z.enum(CURRENCY_CODES).optional(),
  phoneCode: phoneCode.optional(),
  /** Optional: routine settings need no written reason (not in the design or the mockup). The audit row records who and what. */
  reason: optionalReasonSchema,
});
export type CountrySettingsPatch = z.output<typeof CountrySettingsPatchSchema>;

/** A new country (CountrySettings.dc.html "Add country"). It takes no applications from families until that is turned on. */
export const CreateCountrySchema = z.object({
  code: z.string().trim().toUpperCase().regex(/^[A-Z]{2}$/),
  nameEn: z.string().trim().min(1).max(80),
  nameAr: z.string().trim().min(1).max(80),
  currency: z.enum(CURRENCY_CODES),
  phoneCode,
  timeZone: z.string().trim().refine(isTimeZone, 'Expected a time zone such as Africa/Cairo'),
}).strict();
export type CreateCountryInput = z.output<typeof CreateCountrySchema>;
function isTimeZone(v: string): boolean {
  try { new Intl.DateTimeFormat('en', { timeZone: v }); return /^[A-Za-z_]+\/[A-Za-z_/+-]+$/.test(v); } catch { return false; }
}

export const CountryLockSchema = z.object({ reason: reasonSchema });
export type CountryLockInput = z.output<typeof CountryLockSchema>;

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const bilingualText = z.object({ ar: z.string(), en: z.string() });

const webLink = z.union([z.literal(''), z.string().trim().url().startsWith('https://').max(500)]);

/** What a country's card shows on the digital ID (design 12.2). */
export const IdDisplaySchema = z.object({
  photo: z.boolean().default(false),
  coveredMembers: z.boolean().default(true),
  programs: z.boolean().default(true),
  distributionDates: z.boolean().default(true),
  distributionLocations: z.boolean().default(true),
  beneficiarySince: z.boolean().default(true),
});

/** The Phase 4b keys of countries.settings, every one with a default. Unknown keys pass through (settings is open). */
export const CountryReachSettingsSchema = z.object({
  applicationsOpen: z.boolean().default(false),
  applicationsPausedMessage: bilingualText.default({ ar: '', en: '' }),
  invitationExpiryDays: z.number().int().min(1).max(365).default(30),
  quietStart: hhmm.default('21:00'),
  quietEnd: hhmm.default('07:00'),
  fallbackHours: z.number().min(0).max(72).default(6),
  /** Whether staff may start a new registration. What a phone already registered is always accepted. */
  staffIntakeOpen: z.boolean().default(true),
  /** The language the application page opens in. */
  formLanguage: z.enum(['ar', 'en']).default('ar'),
  /** Who came from Gaza, when they arrived in Egypt and their visa. Not set: asked in Egypt only (asksGazaArrival). */
  askGazaArrival: z.boolean().optional(),
  /** Whether "displaced, shelter or tent" can be chosen as the housing. */
  displacedHousing: z.boolean().default(true),
  /** Whether new assistance and distributions may be in USD where the local currency is another one. */
  allowUsd: z.boolean().default(true),
  /** The Phase 4b migration sets this to true for Egypt. */
  familyEmailAllowed: z.boolean().default(false),
  digitalIdOnApproval: z.boolean().default(true),
  spouseCards: z.boolean().default(false),
  idDisplay: IdDisplaySchema.default({}),
  messagingPaused: z.boolean().default(false), // one switch: the global kill switch ships paused; a country pauses only when someone pauses it
  monthlyBudgetUsd: z.number().min(0).nullable().default(null),
  warnPercent: z.number().int().min(1).max(100).default(80),
  hourlyCap: z.number().int().min(1).default(200),
  /** The number a family can call (ruling R9): printed on the ID card and shown on public pages and messages. Empty = none set. */
  helpline: z.string().trim().max(40).default(''),
  /** The family emails (owner's document, 2026-12-30): the footer's details. An empty one is left out of the email. */
  postalAddress: z.string().trim().max(200).default(''),
  contactEmail: z.union([z.literal(''), z.string().trim().email().max(320)]).default(''),
  privacyUrl: webLink.default(''),
  termsUrl: webLink.default(''),
  /** The sign-off: until it is on, only the approval email goes. */
  familyEmailWordingApproved: z.boolean().default(false),
}).passthrough();
export type CountryReachSettings = z.output<typeof CountryReachSettingsSchema>;

const given = (settings: Record<string, unknown>, key: string): boolean | undefined => (typeof settings[key] === 'boolean' ? (settings[key] as boolean) : undefined);
/** One country's switches for the forms of staff, each with its default. */
export const countryForms = (code: string, settings: Record<string, unknown>) => ({
  staffIntakeOpen: given(settings, 'staffIntakeOpen') ?? true,
  gazaArrival: given(settings, 'askGazaArrival') ?? code === 'EG',
  displacedHousing: given(settings, 'displacedHousing') ?? true,
  allowUsd: given(settings, 'allowUsd') ?? true,
});

/** Whether this country sends this message by email at all (its switch per type comes on top). The approval email went before the sign-off existed. */
export const familyEmailOn = (s: Pick<CountryReachSettings, 'familyEmailAllowed' | 'familyEmailWordingApproved'>, purpose: MessagePurpose | 'custom'): boolean =>
  s.familyEmailAllowed && (purpose === 'approval_digital_id' || s.familyEmailWordingApproved);
export type IdDisplay = z.output<typeof IdDisplaySchema>;

/** The keys the Messaging & public section edits, each validated by its own schema in the settings route. */
export const REACH_SETTING_KEYS = Object.keys(CountryReachSettingsSchema.shape) as ReadonlyArray<keyof typeof CountryReachSettingsSchema.shape>;

/** The misuse alerts of a country: a System Admin is told when one person passes one of these. app.misuse_settings (0116) has the same defaults. */
export const ALERT_LIMIT_MAX = 100_000;
const alertLimit = z.number().int().min(1).max(ALERT_LIMIT_MAX);
export const MisuseSettingsSchema = z.object({
  /** More than this many different families opened in a clock hour. */
  alertOpensPerHour: alertLimit.default(60),
  /** More than this many exports, families in CSV files, or people whose ID number was shown, in 24 hours. */
  alertExportsPerDay: alertLimit.default(20),
  alertExportRowsPerDay: alertLimit.default(500),
  alertIdsPerDay: alertLimit.default(10),
  /** This many or more families, exports or ID numbers outside the working hours, in one night. */
  alertOffHours: alertLimit.default(5),
  workStart: hhmm.default('06:00'),
  workEnd: hhmm.default('22:00'),
});
export type MisuseSettings = z.output<typeof MisuseSettingsSchema>;
export const ALERT_LIMIT_KEYS = ['alertOpensPerHour', 'alertExportsPerDay', 'alertExportRowsPerDay', 'alertIdsPerDay', 'alertOffHours'] as const;

/** Each value on its own: one that is missing or unusable is the default, as in app.misuse_settings. */
export function misuseSettings(settings: Record<string, unknown>): MisuseSettings {
  const usable = Object.entries(MisuseSettingsSchema.shape).filter(([k, s]) => s.safeParse(settings[k]).success).map(([k]) => [k, settings[k]]);
  const out = MisuseSettingsSchema.parse(Object.fromEntries(usable));
  return out.workStart === out.workEnd ? { ...out, workStart: '06:00', workEnd: '22:00' } : out;
}

/** How long a country keeps the data of rejected applications and of drafts nobody finished; the nightly job deletes what is older. app.retention_purge (0119) has the same numbers. */
export const RETENTION_LIMITS = {
  purgeDeniedMonths: { default: 12, min: 1, max: 120 },
  purgeDraftDays: { default: 90, min: 7, max: 365 },
} as const;
export type RetentionKey = keyof typeof RETENTION_LIMITS;
export const RETENTION_KEYS = ['purgeDeniedMonths', 'purgeDraftDays'] as const satisfies readonly RetentionKey[];
export const isRetentionPeriod = (key: RetentionKey, value: unknown): value is number =>
  Number.isInteger(value) && (value as number) >= RETENTION_LIMITS[key].min && (value as number) <= RETENTION_LIMITS[key].max;

/** A value that is missing or unusable is the default, as in the database. */
export function retentionSettings(settings: Record<string, unknown>): Record<RetentionKey, number> {
  const at = (k: RetentionKey): number => { const v = settings[k]; return isRetentionPeriod(k, v) ? v : RETENTION_LIMITS[k].default; };
  return { purgeDeniedMonths: at('purgeDeniedMonths'), purgeDraftDays: at('purgeDraftDays') };
}

export const MISUSE_SIGNALS = ['opens', 'exports', 'export_rows', 'ids', 'off_hours'] as const;
export type MisuseSignal = (typeof MISUSE_SIGNALS)[number];
/** What is behind an alert: a family opened, an ID number shown, or a file by its kind. */
export const MISUSE_EVENT_KINDS = ['open', 'id', 'pdf_dashboard', 'pdf_statement', 'csv_families', 'csv_members', 'csv_statement'] as const;
export type MisuseEventKind = (typeof MISUSE_EVENT_KINDS)[number];

export const ReviewAlertSchema = z.object({ note: optionalReasonSchema }).strict();
export type ReviewAlertInput = z.output<typeof ReviewAlertSchema>;

/** A note returned with a saved settings patch: the save went through, and the Country Manager should know this. */
export type CountrySettingsNotice =
  | { code: 'budget_below_spent'; params: { spentUsd: number; budgetUsd: number } }
  | { code: 'spouse_cards_not_retroactive'; params: Record<string, never> };

/** One country's reach tiles on the dashboard: this UTC month's messages and spend, invitations, and public applications waiting. */
export const ReachFiguresSchema = z.object({
  messagesSent: z.number().int().min(0),
  messagesFailed: z.number().int().min(0),
  spendUsd: z.number().min(0),
  invitationsSent: z.number().int().min(0),
  invitationsSubmitted: z.number().int().min(0),
  publicApplicationsAwaiting: z.number().int().min(0),
}).strict();
export type ReachFigures = z.output<typeof ReachFiguresSchema>;

export const ReachDashboardSchema = z.object({
  month: z.string().regex(/^\d{4}-\d{2}$/),
  countries: z.array(z.object({ countryId: z.string(), code: z.string(), name: z.string(), figures: ReachFiguresSchema }).strict()),
  combined: ReachFiguresSchema,
}).strict();
export type ReachDashboard = z.output<typeof ReachDashboardSchema>;

/**
 * One country's 5b dashboard blocks, read live: people per tag (tags are visible to staff; no medical answer is ever read here),
 * the families with outside aid running today, and the pairs of families flagged as possibly sharing a home and still open.
 */
const count = z.number().int().min(0);
/**
 * Outside aid over one range (Main.dc.html "Outside aid reported", no money: amounts are optional and in mixed currencies).
 * `year`: entries running at any time in the last 12 months, out of the active households; `all`: every entry, out of every household
 * ever registered (not draft). Organisations are counted by name (trimmed, case ignored); people are the living members of the
 * reporting households; by type counts households per type of aid as written, most first.
 */
export const OutsideAidRangeSchema = z.object({
  households: count, totalHouseholds: count, organisations: count, people: count,
  byType: z.array(z.object({ type: z.string(), households: count }).strict()),
}).strict();
export type OutsideAidRange = z.output<typeof OutsideAidRangeSchema>;

export const InsightsFiguresSchema = z.object({
  byTag: z.array(z.object({ key: z.string(), name: z.string(), people: z.number().int().min(0) }).strict()),
  /** households/entries: running today. */
  outsideAid: z.object({ households: count, entries: count, year: OutsideAidRangeSchema, all: OutsideAidRangeSchema }).strict(),
  possibleSameHome: z.object({ open: z.number().int().min(0), high: z.number().int().min(0) }).strict(),
}).strict();
export type InsightsFigures = z.output<typeof InsightsFiguresSchema>;

export const InsightsDashboardSchema = z.object({
  countries: z.array(z.object({ countryId: z.string(), code: z.string(), name: z.string(), figures: InsightsFiguresSchema }).strict()),
  combined: InsightsFiguresSchema,
}).strict();
export type InsightsDashboard = z.output<typeof InsightsDashboardSchema>;
