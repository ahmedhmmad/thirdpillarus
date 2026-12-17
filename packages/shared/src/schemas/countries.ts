import { z } from 'zod';
import { reasonSchema } from './common';

export const CountrySettingsPatchSchema = z.object({
  settings: z.record(z.string(), z.unknown()),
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
}).passthrough();
export type CountryReachSettings = z.output<typeof CountryReachSettingsSchema>;
export type IdDisplay = z.output<typeof IdDisplaySchema>;
