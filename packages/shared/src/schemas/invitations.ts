import { z } from 'zod';
import { reasonSchema } from './common';

export const INVITATION_STATUSES = ['queued', 'sent', 'delivered', 'failed', 'opened', 'started', 'submitted', 'expired', 'cancelled'] as const;
/** invitation_full: agreed to all messages; invitation_only: asked for an invitation only (design 5.4). */
export const INVITATION_CONSENT_SOURCES = ['invitation_full', 'invitation_only'] as const;
export type InvitationStatus = (typeof INVITATION_STATUSES)[number];
export type InvitationConsentSource = (typeof INVITATION_CONSENT_SOURCES)[number];

/** The staff member's consent choice for one invitation (design 5.4): full -> `invitation_full`, invitation_only -> `invitation_only`. */
export const INVITATION_CONSENT_LEVELS = ['full', 'invitation_only'] as const;
export type InvitationConsentLevel = (typeof INVITATION_CONSENT_LEVELS)[number];
export const INVITATION_CHANNELS = ['whatsapp', 'sms'] as const;
export const MAX_BULK_INVITATIONS = 200;

/** What the staff member attests to, and what each choice grants. The Arabic wording awaits a native-speaker review. */
export const INVITATION_WORDING_VERSION = '2026-12-v1';
export const INVITATION_WORDING = {
  version: INVITATION_WORDING_VERSION,
  full: {
    en: 'This person agreed to receive WhatsApp messages from Third Pillar about their registration, application status, digital family ID, assistance notifications and distribution reminders.',
    ar: 'وافق هذا الشخص على تلقي رسائل واتساب من ثيرد بيلر بخصوص تسجيله وحالة طلبه وبطاقة العائلة الرقمية وإشعارات المساعدة وتذكيرات التوزيع.',
  },
  invitation_only: {
    en: 'This person asked for an invitation to apply. They agreed to receive this invitation only, and no other messages.',
    ar: 'طلب هذا الشخص دعوة للتقديم. وافق على تلقي هذه الدعوة فقط ولا يوافق على أي رسائل أخرى.',
  },
} as const;

/** The purposes each level grants (a subset of CONSENT purposes). */
export const INVITATION_PURPOSES: Record<InvitationConsentLevel, readonly string[]> = {
  full: ['invitation', 'application_updates', 'digital_id', 'assistance_notifications', 'distribution_reminders'],
  invitation_only: ['invitation'],
};

const text = (max: number) => z.string().trim().max(max);

/** One invitation as staff enter it (one person, or one row of a batch). */
export const InvitationInputSchema = z.object({
  name: text(200),
  phone: text(40).optional(),
  email: text(320).optional(),
  language: z.enum(['ar', 'en']),
  consentLevel: z.enum(INVITATION_CONSENT_LEVELS),
  channel: z.enum(INVITATION_CHANNELS).optional(),
}).strict();
export type InvitationInput = z.output<typeof InvitationInputSchema>;

export const BulkInvitationsSchema = z.object({ rows: z.array(InvitationInputSchema).min(1).max(MAX_BULK_INVITATIONS + 50) }).strict();
export type BulkInvitationsInput = z.output<typeof BulkInvitationsSchema>;
export const CheckInvitationsSchema = BulkInvitationsSchema;

/** Resend: the same contact point by default; a new one starts without the old draft and with a consent recorded now. */
export const ResendInvitationSchema = z.object({
  phone: text(40).optional(),
  email: text(320).optional(),
  consentLevel: z.enum(INVITATION_CONSENT_LEVELS).optional(),
}).strict().default({});
export type ResendInvitationInput = z.output<typeof ResendInvitationSchema>;

export const CancelInvitationSchema = z.object({ reason: reasonSchema }).strict();

/** Why a row was not accepted (the page words each in the current language). */
export const INVITATION_ROW_PROBLEMS = [
  'missing_name', 'needs_contact', 'bad_phone', 'bad_email', 'email_not_allowed', 'already_registered', 'number_stopped', 'invitation_exists', 'duplicate_row',
] as const;
export type InvitationRowProblem = (typeof INVITATION_ROW_PROBLEMS)[number];
