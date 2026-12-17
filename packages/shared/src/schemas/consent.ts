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
