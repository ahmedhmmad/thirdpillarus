import { Inject, Injectable } from '@nestjs/common';
import { sql, type Kysely } from 'kysely';
import type { MessagePurpose } from '@bms/shared';
import type { DB } from '../../platform/db';
import { withTx, type RequestCtx } from '../../platform/tx';
import { MessagingError } from './messaging.errors';
import { OutboxService, type QueueResult } from './outbox.service';

/** A message is final when nothing more will happen to it by itself. `awaiting_investigation` is not: the reconcile job (or staff) settles it first. */
export const FINAL_STATUSES = ['delivered', 'read', 'failed', 'undelivered', 'suppressed'] as const;

interface Original {
  id: string;
  status: string;
  channel: 'whatsapp' | 'sms' | 'email';
  recipient_kind: 'household' | 'staff';
  purpose: MessagePurpose | null;
  household_id: string | null;
  person_id: string | null;
  invitation_id: string | null;
  language: 'ar' | 'en' | null;
  vars: { link?: string };
}

/**
 * Staff send a message again, or on the other phone channel (design 12.8). Each is a NEW outbox row with its own key (`manual:<id>:<action id>`,
 * `channel:<id>:<channel>`), queued like any other: consent, quiet hours, caps and budget are checked as for a first send, and the duplicate
 * guard does not apply to these keys. Only a final original can be sent again: while it may still arrive, sending it twice is the harm.
 */
@Injectable()
export class MessageActionsService {
  constructor(@Inject(OutboxService) private readonly outbox: OutboxService) {}

  resend(ctx: RequestCtx, countryId: string, id: string, actionId: string): Promise<QueueResult> {
    return withTx(ctx, async (tx) => {
      const o = await this.original(tx, countryId, id);
      const key = `manual:${id}:${actionId}`;
      const queued = o.invitation_id
        ? await this.outbox.queueInvitationMessage(tx, { invitationId: o.invitation_id, idempotencyKey: key, language: o.language ?? undefined, link: o.vars.link })
        : await this.outbox.queueHouseholdMessage(tx, this.household(o, key, o.channel as 'whatsapp' | 'sms'));
      await this.audit(tx, 'messaging_manual_resend', id, queued);
      return queued;
    });
  }

  sendOtherChannel(ctx: RequestCtx, countryId: string, id: string, channel: 'whatsapp' | 'sms'): Promise<QueueResult> {
    return withTx(ctx, async (tx) => {
      const o = await this.original(tx, countryId, id);
      if (o.invitation_id) throw new MessagingError('message_action_unsupported', 'An invitation can only be sent again, not on another channel.', { reason: 'invitation' });
      if (channel === o.channel) throw new MessagingError('message_action_unsupported', 'That is the channel it was sent on: use "send again".', { reason: 'same_channel' });
      const queued = await this.outbox.queueHouseholdMessage(tx, this.household(o, `channel:${id}:${channel}`, channel));
      await this.audit(tx, 'messaging_other_channel', id, queued);
      return queued;
    });
  }

  private household(o: Original, key: string, channel: 'whatsapp' | 'sms') {
    return {
      purpose: o.purpose!, householdId: o.household_id!, personId: o.person_id!, channel, language: o.language ?? undefined,
      idempotencyKey: key, trigger: o.id, link: o.vars.link,
    };
  }

  /** The original, only when it is a family message of the caller's country that is final. */
  private async original(tx: Kysely<DB>, countryId: string, id: string): Promise<Original> {
    const o = (await sql<Original>`
      select id, status, channel, recipient_kind, purpose, household_id, person_id, invitation_id, language, vars
      from outbox_messages where id = ${id}::uuid and country_id = ${countryId}::uuid and recipient_kind = 'household'`.execute(tx)).rows[0];
    if (!o) throw new MessagingError('message_not_found', 'Message not found in the selected country');
    if (!(FINAL_STATUSES as readonly string[]).includes(o.status)) throw new MessagingError('message_not_final', 'The message is not final yet', { status: o.status });
    if (o.channel === 'email' || !o.purpose || (!o.invitation_id && (!o.household_id || !o.person_id))) {
      throw new MessagingError('message_action_unsupported', 'Only a WhatsApp or SMS message to a family can be sent again.', { reason: 'not_a_family_phone_message' });
    }
    return o;
  }

  private async audit(tx: Kysely<DB>, kind: string, originalId: string, queued: QueueResult): Promise<void> {
    await sql`select app.audit_business(${kind}, null, ${JSON.stringify({ originalId, newId: queued.outboxId, status: queued.status, reason: queued.reason ?? null })}::jsonb)`.execute(tx);
  }
}
