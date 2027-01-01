import { z } from 'zod';

/** What a person can agree to (the messaging consent log, Phase 4b design 5.5). */
export const CONSENT_PURPOSES = ['invitation', 'application_updates', 'digital_id', 'assistance_notifications', 'distribution_reminders'] as const;
export const CHANNELS = ['whatsapp', 'sms', 'email'] as const;
export const CONSENT_STATUSES = ['granted', 'withdrawn'] as const;
export const CONSENT_EXCEPTION_KINDS = [
  'shared_across_households', 'relative_number', 'ambiguous', 'start_shared_number', 'invitation_unmatched',
] as const;

export type ConsentPurpose = (typeof CONSENT_PURPOSES)[number];
export type Channel = (typeof CHANNELS)[number];
export type ConsentStatus = (typeof CONSENT_STATUSES)[number];
export type ConsentExceptionKind = (typeof CONSENT_EXCEPTION_KINDS)[number];

export const ConsentPurposeSchema = z.enum(CONSENT_PURPOSES);
export const ChannelSchema = z.enum(CHANNELS);

/** Where a consent event came from (design 5.5). */
export const CONSENT_SOURCES = [
  'legacy_consent', 'invitation_full', 'invitation_only', 'public_form', 'staff_intake', 'staff_recorded', 'import_evidence',
  'stop_reply', 'start_reply', 'staff_withdrawal', 'legacy_undo', 'unsubscribe_link',
] as const;
export type ConsentSource = (typeof CONSENT_SOURCES)[number];

/** POST /api/persons/:id/messaging-consent: staff record a grant or a withdrawal for one contact point. A withdrawal needs a reason. */
export const RecordMessagingConsentSchema = z.object({
  contact: z.union([z.object({ phoneNumberId: z.string().uuid() }).strict(), z.object({ email: z.string().trim().email().max(320) }).strict()]),
  status: z.enum(CONSENT_STATUSES),
  purposes: z.array(ConsentPurposeSchema).min(1).transform((p) => [...new Set(p)]),
  channels: z.array(ChannelSchema).min(1).transform((c) => [...new Set(c)]),
  wordingVersion: z.string().trim().min(1).max(50).optional(),
  consentedOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  reason: z.string().trim().max(1000).optional(),
});
export type RecordMessagingConsentInput = z.output<typeof RecordMessagingConsentSchema>;

// ---- legacy consent migration (design 7, 12.5)

/** The purposes a legacy migration can cover (an invitation consent is never assumed), and the default three. */
export const MIGRATION_PURPOSES = ['application_updates', 'digital_id', 'assistance_notifications', 'distribution_reminders'] as const;
export const DEFAULT_MIGRATION_PURPOSES = ['application_updates', 'digital_id', 'assistance_notifications'] as const;
export type MigrationPurpose = (typeof MIGRATION_PURPOSES)[number];
/** The household statuses that count as existing beneficiaries (design 7). */
export const MIGRATION_HOUSEHOLD_STATUSES = ['active', 'active_imported', 'waiting_list'] as const;
/** What the dry run reports for every (person, number); `grant` is the only one that is written. */
export const MIGRATION_CATEGORIES = [
  'not_eligible', 'no_phone', 'invalid_phone', 'already_consented', 'opted_out', 'relative_number',
  'shared_across_households', 'ambiguous', 'exception_resolved', 'grant',
] as const;
export type MigrationCategory = (typeof MIGRATION_CATEGORIES)[number];

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

/** POST /api/consent-migration/dry-run. `cutoff` is a date, never later than today. */
export const ConsentMigrationDryRunSchema = z.object({
  countryId: z.string().uuid().optional(),
  cutoff: isoDate,
  /** The shared institutional evidence of the prior consent. `date` (default: the cutoff) becomes `consented_on`. */
  evidence: z.object({
    description: z.string().trim().min(1).max(1000),
    reference: z.string().trim().max(200).optional(),
    date: isoDate.optional(),
  }).strict().optional(),
  purposes: z.array(z.enum(MIGRATION_PURPOSES)).min(1).transform((p) => [...new Set(p)]).optional(),
}).strict();
export type ConsentMigrationDryRunInput = z.output<typeof ConsentMigrationDryRunSchema>;

/** POST /api/consent-migration/run: the dry run's id and the typed confirmation `RUN <count>`. */
export const ConsentMigrationRunSchema = z.object({
  dryRunId: z.string().uuid(),
  confirm: z.string().trim().min(1).max(40),
  reason: z.string().trim().max(1000).optional(),
}).strict();
export type ConsentMigrationRunInput = z.output<typeof ConsentMigrationRunSchema>;

/** POST /api/consent-migration/batches/:id/undo. */
export const ConsentMigrationUndoSchema = z.object({ reason: z.string().trim().min(1).max(1000) }).strict();
export type ConsentMigrationUndoInput = z.output<typeof ConsentMigrationUndoSchema>;

export const CONSENT_ARRANGEMENTS = ['shared_family_phone', 'neighbour_phone', 'relative_phone', 'other'] as const;

/**
 * POST /api/consent-exceptions: resolves one exception. `decisions` has one entry per person the exception lists (grant or decline);
 * a grant stays within the batch's evidence scope. An exception that carries no grant (`start_shared_number`, `invitation_unmatched`) takes none.
 */
export const ResolveConsentExceptionSchema = z.object({
  exceptionId: z.string().uuid(),
  arrangement: z.enum(CONSENT_ARRANGEMENTS),
  note: z.string().trim().max(1000).optional(),
  decisions: z.array(z.object({ personId: z.string().uuid(), grant: z.boolean() }).strict()).max(50).default([]),
}).strict();
export type ResolveConsentExceptionInput = z.output<typeof ResolveConsentExceptionSchema>;
