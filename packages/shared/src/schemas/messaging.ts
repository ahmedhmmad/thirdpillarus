import { z } from 'zod';
import type { ConsentPurpose } from './consent';

/** Every message type (design 5.2). Phase 4b builds the first three; the rest are Phase 4c. */
export const MESSAGE_PURPOSES = [
  'invitation', 'application_received', 'approval_digital_id', 'waiting_list', 'not_approved', 'additional_document', 'distribution_reminder',
] as const;
export const PHASE_4B_PURPOSES = ['invitation', 'application_received', 'approval_digital_id'] as const;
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

