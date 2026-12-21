import { z } from 'zod';
import type { ConsentPurpose } from './consent';

/** Every message type (design 5.2). Phase 4b built the first three; Phase 4c the rest. */
export const MESSAGE_PURPOSES = [
  'invitation', 'application_received', 'approval_digital_id', 'waiting_list', 'not_approved', 'additional_document', 'distribution_reminder',
] as const;
export type MessagePurpose = (typeof MESSAGE_PURPOSES)[number];

/** The consent a message needs: every listed purpose must be in force for the person, contact point and channel. */
export const PURPOSE_CONSENT: Record<MessagePurpose, ConsentPurpose[]> = {
  invitation: ['invitation'],
  application_received: ['application_updates'],
  approval_digital_id: ['application_updates', 'digital_id'],
  waiting_list: ['application_updates'],
  not_approved: ['application_updates'],
  additional_document: ['application_updates'],
  distribution_reminder: ['distribution_reminders'],
};

/** Outbox statuses: the staff-email ones ('sending') stay. */
export const OUTBOX_STATUSES = [
  'queued', 'processing', 'accepted', 'sending', 'sent', 'delivered', 'read', 'failed', 'undelivered', 'suppressed', 'awaiting_investigation',
] as const;
export type OutboxStatus = (typeof OUTBOX_STATUSES)[number];

export const SENDER_KINDS = ['whatsapp', 'sms_number', 'sms_alpha', 'messaging_service'] as const;
export const TEMPLATE_WHATSAPP_STATES = ['approved', 'pending', 'rejected', 'paused', 'disabled', 'missing'] as const;
export const MESSAGE_TIMINGS = ['immediate', 'one_hour', 'next_morning'] as const;
export type MessageTiming = (typeof MESSAGE_TIMINGS)[number];

export const MessagePurposeSchema = z.enum(MESSAGE_PURPOSES);
export const MessageTimingSchema = z.enum(MESSAGE_TIMINGS);

/** A distribution reminder's timing: immediately, or this many days before the distribution. */
export const REMINDER_TIMINGS = ['immediate', 'd7', 'd3', 'd2', 'd1'] as const;
/** What else the reminder does: nothing, again on the morning of the distribution, or then every 3 days during late collection. */
export const REMINDER_REPEATS = ['none', 'day', 'late'] as const;
export type ReminderRepeat = (typeof REMINDER_REPEATS)[number];
/** Every value `messaging_type_settings.timing` takes. */
export const TYPE_TIMINGS = [...MESSAGE_TIMINGS, 'd7', 'd3', 'd2', 'd1'] as const;
export type TypeTiming = (typeof TYPE_TIMINGS)[number];

/** The timings each type offers (the mockup's message types panel), its default first. Invitation is not in the panel: it keeps 4b's three. */
const PURPOSE_TIMINGS: Record<MessagePurpose, readonly TypeTiming[]> = {
  invitation: MESSAGE_TIMINGS,
  application_received: ['immediate', 'one_hour'],
  approval_digital_id: ['immediate', 'one_hour', 'next_morning'],
  waiting_list: ['immediate', 'next_morning'],
  not_approved: ['next_morning', 'immediate'],
  additional_document: ['immediate', 'next_morning'],
  distribution_reminder: REMINDER_TIMINGS,
};
export const purposeTimings = (p: MessagePurpose): readonly TypeTiming[] => PURPOSE_TIMINGS[p];
/** The timing a country uses until it saves one. */
export const purposeDefaultTiming = (p: MessagePurpose): TypeTiming => PURPOSE_TIMINGS[p][0]!;
/** Call 1: the four 4c types start off, so a deploy never sends a message nobody chose; the 4b types keep sending as before. */
export const purposeDefaultEnabled = (p: MessagePurpose): boolean => p === 'invitation' || p === 'application_received' || p === 'approval_digital_id';

/** One type's settings as the API takes them; the purpose rules are checked by the service, so each refusal carries its own code. */
export const MessageTypeSettingInputSchema = z.object({
  countryId: z.string().uuid(),
  purpose: MessagePurposeSchema,
  enabled: z.boolean(),
  timing: z.enum(TYPE_TIMINGS),
  repeat: z.enum(REMINDER_REPEATS).optional(),
});
export type MessageTypeSettingInput = z.infer<typeof MessageTypeSettingInputSchema>;

/** A type's settings: the timing is one the purpose offers, and only the reminder has a repeat. */
export const MessageTypeSettingSchema = MessageTypeSettingInputSchema.omit({ countryId: true }).superRefine((v, ctx) => {
  if (!purposeTimings(v.purpose).includes(v.timing)) ctx.addIssue({ code: 'custom', path: ['timing'], message: `Allowed: ${purposeTimings(v.purpose).join(', ')}` });
  if (v.repeat !== undefined && v.purpose !== 'distribution_reminder') ctx.addIssue({ code: 'custom', path: ['repeat'], message: 'Only the distribution reminder repeats' });
});
export type MessageTypeSetting = z.infer<typeof MessageTypeSettingSchema>;


// ---- the System Admin settings API (design 5.1)
const sid = (prefix: string) => z.string().trim().regex(new RegExp(`^${prefix}[0-9a-fA-F]{32}$`), `Must be a Twilio ${prefix} SID`);
const configVersion = z.number().int().min(0);

/** Secrets are write-only: left out or empty means "keep the active one". */
export const MessagingCredentialsSchema = z.object({
  /** Both left out (or empty): only the Turnstile keys are saved, the Twilio set stays as it is. */
  accountSid: z.literal('').or(sid('AC')).optional().transform((v) => v || undefined),
  apiKeySid: z.literal('').or(sid('SK')).optional().transform((v) => v || undefined),
  apiKeySecret: z.string().max(200).optional(),
  authToken: z.string().max(200).optional(),
  turnstileSiteKey: z.string().trim().max(200).optional(),
  turnstileSecret: z.string().max(200).optional(),
  expectedConfigVersion: configVersion,
});
export type MessagingCredentialsInput = z.infer<typeof MessagingCredentialsSchema>;

export const MessagingRollbackSchema = z.object({ historyId: z.string().regex(/^\d{1,18}$/), expectedConfigVersion: configVersion });
export type MessagingRollbackInput = z.infer<typeof MessagingRollbackSchema>;

export const MessagingPausedSchema = z.object({ paused: z.boolean() });

/** One country's senders and its purpose x language templates, replaced as a whole. */
export const MessagingMappingsSchema = z.object({
  countryId: z.string().uuid(),
  whatsappSenderSid: z.string().trim().min(1).max(64).nullable(),
  smsSenderSid: z.string().trim().min(1).max(64).nullable(),
  mappings: z.array(z.object({ purpose: MessagePurposeSchema, language: z.enum(['ar', 'en']), contentSid: z.string().trim().min(1).max(64) })).max(64),
}).refine((v) => new Set(v.mappings.map((m) => `${m.purpose}/${m.language}`)).size === v.mappings.length, { message: 'Each purpose and language can be mapped once', path: ['mappings'] });
export type MessagingMappingsInput = z.infer<typeof MessagingMappingsSchema>;

/** A test message to one number the admin types, through the outbox. `confirm` is checked by the service (`confirm_required`), not here, so the refusal carries its own text. */
export const MessagingTestMessageSchema = z.object({
  number: z.string().trim().regex(/^\+[1-9]\d{6,14}$/, 'Must be an E.164 number such as +970590000000'),
  countryId: z.string().uuid(),
  purpose: MessagePurposeSchema,
  channel: z.enum(['whatsapp', 'sms']),
  confirm: z.boolean().optional(),
});
export type MessagingTestMessageInput = z.infer<typeof MessagingTestMessageSchema>;

/** Staff send a message again. `actionId` is made by the page for this click: the same click sent twice makes one message (key `manual:<id>:<actionId>`). */
export const MessageResendSchema = z.object({ actionId: z.string().uuid() });
export type MessageResendInput = z.infer<typeof MessageResendSchema>;

/**
 * Staff answer a family's reply in free text, inside 24 hours of the family's last message (WhatsApp's service window). `inboundId` is the
 * reply answered (the thread id `i:<n>` or the bare number): the answer goes to its number and channel. The country is x-country-id.
 */
export const HouseholdReplySchema = z.object({
  inboundId: z.string().regex(/^(i:)?\d{1,19}$/, 'Must be the id of a reply on the thread'),
  body: z.string().trim().min(1).max(1000),
});
export type HouseholdReplyInput = z.infer<typeof HouseholdReplySchema>;

/** Staff send the same message on the other phone channel (key `channel:<id>:<channel>`). */
export const MessageOtherChannelSchema = z.object({ channel: z.enum(['whatsapp', 'sms']) });
export type MessageOtherChannelInput = z.infer<typeof MessageOtherChannelSchema>;
