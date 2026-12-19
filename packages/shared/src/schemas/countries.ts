import { z } from 'zod';
import { reasonSchema } from './common';

export const FieldPolicySchema = z.object({ hubRequired: z.boolean(), supervisorPinRequired: z.boolean() });
export function fieldPolicy(code: string, settings: Record<string, unknown>): z.output<typeof FieldPolicySchema> {
  const required = code === 'GZ' || code === 'WB';
  return {
    hubRequired: typeof settings.hubRequired === 'boolean' ? settings.hubRequired : required,
    supervisorPinRequired: typeof settings.supervisorPinRequired === 'boolean' ? settings.supervisorPinRequired : required,
  };
}

export const CountrySettingsPatchSchema = z.object({
  settings: z.record(z.string(), z.unknown()).superRefine((settings, ctx) => {
    for (const key of ['hubRequired', 'supervisorPinRequired']) {
      if (key in settings && typeof settings[key] !== 'boolean') {
        ctx.addIssue({ code: 'custom', path: [key], message: 'Expected a boolean' });
      }
    }
  }),
  reason: reasonSchema,
});
export type CountrySettingsPatch = z.output<typeof CountrySettingsPatchSchema>;

export const CountryLockSchema = z.object({ reason: reasonSchema });
export type CountryLockInput = z.output<typeof CountryLockSchema>;

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const bilingualText = z.object({ ar: z.string(), en: z.string() });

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
  /** The Phase 4b migration sets this to true for Egypt. */
  familyEmailAllowed: z.boolean().default(false),
  digitalIdOnApproval: z.boolean().default(true),
  spouseCards: z.boolean().default(false),
  idDisplay: IdDisplaySchema.default({}),
  messagingPaused: z.boolean().default(true),
  monthlyBudgetUsd: z.number().min(0).nullable().default(null),
  warnPercent: z.number().int().min(1).max(100).default(80),
  hourlyCap: z.number().int().min(1).default(200),
  /** The number a family can call (ruling R9): printed on the ID card and shown on public pages and messages. Empty = none set. */
  helpline: z.string().trim().max(40).default(''),
}).passthrough();
export type CountryReachSettings = z.output<typeof CountryReachSettingsSchema>;
export type IdDisplay = z.output<typeof IdDisplaySchema>;

/** The keys the Messaging & public section edits, each validated by its own schema in the settings route. */
export const REACH_SETTING_KEYS = Object.keys(CountryReachSettingsSchema.shape) as ReadonlyArray<keyof typeof CountryReachSettingsSchema.shape>;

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
