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
  'stop_reply', 'start_reply', 'staff_withdrawal',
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
