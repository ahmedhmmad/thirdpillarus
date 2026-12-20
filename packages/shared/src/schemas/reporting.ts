import { z } from 'zod';
import { MoneySchema } from '../money';
import { isValidTimeZone } from '../tz';
import { uuidSchema } from './common';
import { IsoDateSchema } from './families';

export const PERIOD_KINDS = ['month', 'd30', 'quarter', 'year', 'custom'] as const;
export const EXPORT_KINDS = ['dashboard', 'statement'] as const;
export const EXPORT_STATUSES = ['queued', 'running', 'done', 'failed'] as const;
export const EXPORT_SECTIONS = ['key_figures', 'applications', 'people_served', 'assistance'] as const;
export const AGE_BANDS = ['a0_5', 'a6_12', 'a13_17', 'a18_35', 'a36_59', 'a60', 'unknown'] as const;
/** Every metric group shows one of these. `current` = as of the computation, `selected_period` = the chosen period. */
export const METRIC_TIME_SCOPES = ['current', 'selected_period', 'all_time'] as const;
/** Raised whenever a definition of the dashboard figures changes (call 4). Stored in every snapshot and frozen export. */
export const CALC_VERSION = 1;
export const MAX_PERIOD_DAYS = 366;

export type PeriodKind = (typeof PERIOD_KINDS)[number];
export type ExportKind = (typeof EXPORT_KINDS)[number];
export type ExportStatus = (typeof EXPORT_STATUSES)[number];
export type ExportSection = (typeof EXPORT_SECTIONS)[number];
export type AgeBand = (typeof AGE_BANDS)[number];
export type MetricTimeScope = (typeof METRIC_TIME_SCOPES)[number];

const DAY_MS = 86_400_000;
/** Whole days from `from` to `to` inclusive. */
export const spanDays = (from: string, to: string): number => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS) + 1;

const StandardPeriod = z.object({ kind: z.enum(['month', 'd30', 'quarter', 'year']) }).strict();
const CustomPeriod = z.object({ kind: z.literal('custom'), from: IsoDateSchema, to: IsoDateSchema }).strict();

/** A standard period, or a custom range: from <= to and at most 366 days. */
export const PeriodSchema = z.discriminatedUnion('kind', [StandardPeriod, CustomPeriod]).superRefine((p, ctx) => {
  if (p.kind !== 'custom') return;
  if (p.from > p.to) ctx.addIssue({ code: 'custom', path: ['from'], message: 'from must not be after to' });
  else if (spanDays(p.from, p.to) > MAX_PERIOD_DAYS) ctx.addIssue({ code: 'custom', path: ['to'], message: `range must be at most ${MAX_PERIOD_DAYS} days` });
});
export type Period = z.infer<typeof PeriodSchema>;

/** PeriodSchema that also refuses a custom `to` after `today` (the chosen country's local date). */
export const refinePeriod = (today: string) =>
  PeriodSchema.superRefine((p, ctx) => {
    if (p.kind === 'custom' && p.to > today) ctx.addIssue({ code: 'custom', path: ['to'], message: 'to must not be in the future' });
  });

const countryIds = z.array(uuidSchema).min(1).max(20).refine((a) => new Set(a).size === a.length, 'countryIds must be unique');

export const DashboardQuerySchema = z.object({ countryIds, period: PeriodSchema });
export type DashboardQuery = z.infer<typeof DashboardQuerySchema>;

/** Money in minor units, as a string (may be negative). */
const minor = z.string().regex(/^-?\d+$/, 'expected an integer string of minor units');
const count = z.number().int().nonnegative();

const bands = Object.fromEntries(AGE_BANDS.map((b) => [b, count])) as Record<AgeBand, typeof count>;

const ByProgram = z.object({ programId: uuidSchema, nameEn: z.string(), nameAr: z.string(), events: count, netUsdMinor: minor }).strict();
const ByCurrency = z.object({ currency: z.string(), grossMinor: minor, reversedMinor: minor, netMinor: minor }).strict();
const PartnerRow = z.object({
  partnerId: uuidSchema, name: z.string(), country: z.string(), programs: count, distributions: count, families: count, people: count, usdMinor: minor,
}).strict();

export const DashboardFiguresSchema = z.object({
  calcVersion: z.number().int().positive(),
  current: z.object({
    activeFamilies: count, activeAdults: count, dependents: count, ageUnknown: count, applicationsPending: count,
    attention: z.object({
      openReview: z.object({ application: count, missing_documents: count, safeguarding_visit: count, zakat_review: count }).strict(),
      assistanceNeedsReview: count, duplicates: count, pendingRateEvents: count, reversalRequests: count, distributionsWithoutSheet: count,
      // default: snapshots stored before migration 0074 lack it until their next refresh
      messageProblems: count.default(0),
    }).strict(),
  }).strict(),
  period: z.object({
    registrations: z.object({ newFamilies: count, newAdults: count }).strict(),
    applications: z.object({
      received: count, approved: count, waitingList: count, denied: count,
      secondsApproved: count, secondsWaitingList: count, secondsDenied: count,
    }).strict(),
    assistance: z.object({
      events: count, reversalEvents: count, pendingRateEvents: count,
      grossUsdMinor: minor, reversedUsdMinor: minor, netUsdMinor: minor,
      staff: count, programs: count, byProgram: z.array(ByProgram), byCurrency: z.array(ByCurrency),
    }).strict(),
    reach: z.object({
      directBeneficiaries: count, householdsServed: count, householdMembersReached: count,
      gender: z.object({ female: count, male: count, unknown: count }).strict(),
      age: z.object(bands).strict(),
    }).strict(),
  }).strict(),
  allTime: z.object({ partners: z.array(PartnerRow) }).strict(),
}).strict();
export type DashboardFigures = z.infer<typeof DashboardFiguresSchema>;

/** Internal id sets of a snapshot: UUIDs of staff, programs and partner-program links only. Never in an API response. */
export const DistinctIdsSchema = z.object({
  staffIds: z.array(uuidSchema),
  programIds: z.array(uuidSchema),
  partnerProgramIds: z.record(uuidSchema, z.array(uuidSchema)),
}).strict();

export const SnapshotFiguresSchema = DashboardFiguresSchema.extend({ distinct: DistinctIdsSchema });
export type SnapshotFigures = z.infer<typeof SnapshotFiguresSchema>;

const Instant = z.string().datetime({ offset: true });

export const DashboardResponseSchema = z.object({
  countries: z.array(z.object({
    countryId: uuidSchema, code: z.string(), name: z.string(), currency: z.string(), timeZone: z.string(),
    from: IsoDateSchema, to: IsoDateSchema, asOf: Instant, snapshotVersion: z.string().nullable(), figures: DashboardFiguresSchema,
  }).strict()),
  combined: z.object({ asOf: Instant, sameRange: z.boolean(), figures: DashboardFiguresSchema }).strict(),
  stale: z.boolean(),
}).strict();
export type DashboardResponse = z.infer<typeof DashboardResponseSchema>;

export const RecentSchema = z.object({
  events: z.array(z.object({
    date: IsoDateSchema, name: z.string(), program: z.string(), countryCode: z.string(), amount: MoneySchema, usd: z.string().optional(), by: z.string(),
  }).strict()).optional(),
  pendingApplications: z.array(z.object({
    reviewItemId: uuidSchema, name: z.string(), source: z.string(), people: count, assignedTo: z.string().optional(), waitingDays: count,
  }).strict()).optional(),
}).strict();
export type Recent = z.infer<typeof RecentSchema>;

const lang = z.enum(['en', 'ar']);
const displayTimeZone = z.string().refine(isValidTimeZone, 'displayTimeZone must be an IANA time zone');

export const CreateExportSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('dashboard'),
    countryIds,
    period: PeriodSchema,
    sections: z.array(z.enum(EXPORT_SECTIONS)).min(1).refine((a) => new Set(a).size === a.length, 'sections must be unique'),
    lang,
    displayTimeZone,
    snapshotVersions: z.array(z.object({ countryId: uuidSchema, version: z.string().min(1) }).strict()).max(20).optional(),
  }).strict(),
  z.object({ kind: z.literal('statement'), personId: uuidSchema, lang, displayTimeZone }).strict(),
]);
export type CreateExportInput = z.infer<typeof CreateExportSchema>;

/** What `report_exports.report_data` holds. It is captured on the server at request time; the worker renders only this. */
export const ExportDataSchema = z.discriminatedUnion('kind', [
  z.object({
    schemaVersion: z.literal(1),
    kind: z.literal('dashboard'),
    calcVersion: z.number().int().positive(),
    lang,
    displayTimeZone,
    sections: z.array(z.enum(EXPORT_SECTIONS)).min(1),
    asOf: Instant,
    sameRange: z.boolean(),
    countries: z.array(z.object({
      countryId: uuidSchema, code: z.string(), name: z.string(), from: IsoDateSchema, to: IsoDateSchema, asOf: Instant, figures: DashboardFiguresSchema,
    }).strict()).min(1),
    combined: DashboardFiguresSchema,
  }).strict(),
  z.object({
    schemaVersion: z.literal(1),
    kind: z.literal('statement'),
    lang,
    displayTimeZone,
    familyRef: z.string(),
    personName: z.string(),
    asOf: Instant,
    columns: z.array(z.string()),
    rows: z.array(z.array(z.string())),
  }).strict(),
]);
export type ExportData = z.infer<typeof ExportDataSchema>;

export const ExportSchema = z.object({
  id: uuidSchema,
  kind: z.enum(EXPORT_KINDS),
  status: z.enum(EXPORT_STATUSES),
  fileName: z.string(),
  createdAt: Instant,
  finishedAt: Instant.optional(),
  dataAsOf: Instant,
  error: z.string().optional(),
  errorParams: z.record(z.string(), z.union([z.string(), z.number()])).optional(),
}).strict();
export type Export = z.infer<typeof ExportSchema>;
