import { createHash, randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { sql, type Kysely } from 'kysely';
import {
  CountryReachSettingsSchema, familyEmailOn, MESSAGE_TIMINGS, nextMorning, PURPOSE_CONSENT, purposeDefaultEnabled, purposeDefaultTiming, smsSegments,
  type Channel, type MessagePurpose, type MessageTiming, type MessagingTestMessageInput, type TypeTiming,
} from '@bms/shared';
import { CUSTOM_EMAIL_CONSENT, type FamilyEmailQueued } from '@bms/shared/src/messaging/family-email-texts';
import { emailStopped, emailWithdrawn, quietUntil } from '@bms/messaging';
import { DB_TOKEN, type DB } from '../../platform/db';
import { withTx, type RequestCtx } from '../../platform/tx';
import { NotifyService } from '../notify/notify.service';
import { ConsentService } from './consent.service';
import { requireMessagingSettings } from './messaging-access';
import { MessagingError } from './messaging.errors';

/** Why a family message was not sent. `global_paused` and `country_paused` are kept for the Messages log: a pause HOLDS the row (`hold_reason = 'paused'`), it never suppresses one. */
export type SuppressReason =
  | 'no_consent' | 'no_contact' | 'type_disabled' | 'country_paused' | 'global_paused' | 'no_mapping' | 'template_not_approved' | 'budget_exhausted'
  | 'invitation_closed' | 'duplicate_recent' | 'recipient_not_allowed'
  // Phase 4c: the trigger was undone or changed before the message went, the reminder is no longer needed, or its day passed
  | 'decision_undone' | 'distribution_changed' | 'document_resolved' | 'reminder_not_needed' | 'reminder_expired';

/** Why queued messages are cancelled (OutboxService.cancelUnsent). */
export type CancelReason = 'decision_undone' | 'distribution_changed' | 'document_resolved';

export interface QueueResult { outboxId: string; status: 'queued' | 'suppressed'; reason?: SuppressReason }

export interface HouseholdMessage {
  purpose: MessagePurpose;
  householdId: string;
  personId: string;
  /** One channel only; left out, WhatsApp is tried first, then SMS. */
  channel?: Channel;
  language?: 'ar' | 'en';
  idempotencyKey: string;
  /** The record that caused the message (an application id, a digital ID id): for the log and the key, never sent. */
  trigger: string;
  /** The one variable the caller owns: a reference to the token behind the link the family opens (`digital:<digital id>`). Never the link itself: the worker unseals the token when it sends. */
  linkRef?: string;
  /** In place of `linkRef`, for an email only: makes the link when it is known that the email goes, so none is made for nothing. */
  makeLink?: () => Promise<string>;
  /** An email sent at once waits this long, so that several changes made together come in one email. */
  settleMinutes?: number;
  /** A reminder's own send moment (09:00 local on its date) in place of the type's timing; quiet hours still apply. Null: now. */
  notBefore?: Date | null;
  /** Internal fields the worker checks at send time (a reminder's distribution, recipient, version and date): never rendered. */
  vars?: Record<string, string>;
  /** False: the caller decides whether a template problem opens the household's message problem (a reminder, call 6). */
  openProblem?: boolean;
}

export interface InvitationMessage {
  invitationId: string;
  idempotencyKey: string;
  language?: 'ar' | 'en';
}

type PhoneChannel = 'whatsapp' | 'sms';
const PHONE_CHANNELS: readonly PhoneChannel[] = ['whatsapp', 'sms'];
/** A staff free text may answer the family this long after its last message (WhatsApp's customer service window). */
const REPLY_WINDOW_MS = 24 * 3_600_000;

interface Schedule { notBefore: Date | null; hold: 'paused' | null }

interface Row {
  channel: Channel;
  /** Set on a family email row (the address the consent was recorded for); null on a phone row. */
  email?: string | null;
  /** Null on an email staff send by hand, which names its template instead. */
  purpose: MessagePurpose | null;
  emailTemplateId?: string;
  countryId: string;
  language: 'ar' | 'en';
  phoneNumberId: string | null;
  householdId: string | null;
  personId: string | null;
  invitationId: string | null;
  template: string;
  vars: Record<string, string>;
  notBefore: Date | null;
  hold: 'paused' | null;
  suppress: SuppressReason | null;
}

/**
 * The outbox for family messages (design 5.3). Queueing runs in the caller's transaction: it records the message (or why there will be
 * none), and an immediately sendable one also queues its pg-boss job in the same transaction. Nothing here calls Twilio. Consent is
 * checked here and again by the worker right before it sends. Staff work is never blocked: a held or suppressed message is a row, not an error.
 */
@Injectable()
export class OutboxService {
  /** Replaced by tests that need a fixed clock. */
  now: () => Date = () => new Date();

  constructor(
    @Inject(DB_TOKEN) private readonly db: Kysely<DB>,
    @Inject(ConsentService) private readonly consent: ConsentService,
    @Inject(NotifyService) private readonly notify: NotifyService,
  ) {}

  /** One row per message: the idempotency key is unique, and queueing the same key again returns the first row unchanged. */
  async queueHouseholdMessage(tx: Kysely<DB>, m: HouseholdMessage): Promise<QueueResult> {
    const existing = await this.byKey(tx, m.idempotencyKey);
    if (existing) return existing;

    const p = (await sql<{ country_id: string; preferred_language: 'ar' | 'en' }>`
      select p.country_id, h.preferred_language from persons p
      join households h on h.id = p.household_id and h.country_id = p.country_id
      where p.id = ${m.personId}::uuid and p.household_id = ${m.householdId}::uuid`.execute(tx)).rows[0];
    if (!p) throw new MessagingError('consent_person_not_found', 'Person not found in the selected country');
    const language = m.language ?? p.preferred_language;
    const base = { purpose: m.purpose, countryId: p.country_id, language, householdId: m.householdId, personId: m.personId, invitationId: null, template: m.purpose, vars: { ...m.vars, ...(m.linkRef ? { linkRef: m.linkRef } : {}) } as Record<string, string> };

    const phoneChannels = (m.channel ? [m.channel] : [...PHONE_CHANNELS]).filter((c): c is PhoneChannel => c === 'whatsapp' || c === 'sms');
    const contacts = (await sql<{ id: string }>`
      select pc.phone_number_id as id from person_contacts pc
      where pc.person_id = ${m.personId}::uuid and pc.phone_number_id is not null
      order by case pc.contact_role when 'own' then 0 when 'relative' then 1 else 2 end, pc.created_at, pc.id`.execute(tx)).rows.map((r) => r.id);
    const first = { channel: (phoneChannels[0] ?? m.channel ?? 'whatsapp') as Channel, notBefore: null, hold: null } as const;
    if (contacts.length === 0 || phoneChannels.length === 0) {
      return this.insert(tx, m.idempotencyKey, { ...base, ...first, phoneNumberId: null, suppress: 'no_contact' });
    }

    let chosen: { channel: PhoneChannel; phoneNumberId: string } | null = null;
    for (const channel of phoneChannels) {
      for (const phoneNumberId of contacts) {
        let all = true;
        for (const purpose of PURPOSE_CONSENT[m.purpose]) {
          if (!(await this.consent.canSend(tx, { personId: m.personId, contactKey: `p:${phoneNumberId}`, channel, purpose }))) { all = false; break; }
        }
        if (all) { chosen = { channel, phoneNumberId }; break; }
      }
      if (chosen) break;
    }
    if (!chosen) return this.insert(tx, m.idempotencyKey, { ...base, ...first, phoneNumberId: contacts[0]!, suppress: 'no_consent' });

    const plan = await this.plan(tx, p.country_id, m.purpose, language, chosen.channel, m.notBefore);
    if (plan.suppress) {
      const r = await this.insert(tx, m.idempotencyKey, { ...base, channel: chosen.channel, phoneNumberId: chosen.phoneNumberId, notBefore: null, hold: null, suppress: plan.suppress });
      if (plan.suppress === 'template_not_approved' && m.openProblem !== false) await this.openReviewItem(tx, p.country_id, m.householdId, m.personId);
      return r;
    }
    return this.insert(tx, m.idempotencyKey, { ...base, channel: chosen.channel, phoneNumberId: chosen.phoneNumberId, notBefore: plan.schedule.notBefore, hold: plan.schedule.hold, suppress: null });
  }

  /**
   * The family email of one message (design 5.2): sent only where the country allows family email, to an address the person gave consent
   * for on the email channel (purposes of the message type), with the language of the household. The address comes from the consent log, not
   * from a contact row. The approval email goes to an address given on the application whatever was chosen about messages (owner, 2026-12-30),
   * unless the person withdrew email since. Returns null when the person has no email in force for this message (nothing is recorded: staff see the consent block).
   * Email obeys the same kill switches and quiet hours as WhatsApp and SMS (the global and country pause hold it, quiet hours set `not_before`);
   * the worker checks them and consent again right before it sends. The row names the link by reference, as a phone message does.
   */
  async queueHouseholdEmail(tx: Kysely<DB>, m: HouseholdMessage): Promise<QueueResult | null> {
    const existing = await this.byKey(tx, m.idempotencyKey);
    if (existing) return existing;
    const p = (await sql<{ country_id: string; preferred_language: 'ar' | 'en'; settings: unknown; given: string | null }>`
      select p.country_id, h.preferred_language, c.settings, nullif(trim(p.details ->> 'email'), '') as given from persons p
      join households h on h.id = p.household_id and h.country_id = p.country_id
      join countries c on c.id = p.country_id
      where p.id = ${m.personId}::uuid and p.household_id = ${m.householdId}::uuid`.execute(tx)).rows[0];
    if (!p) throw new MessagingError('consent_person_not_found', 'Person not found in the selected country');
    const parsed = CountryReachSettingsSchema.safeParse(p.settings);
    if (!familyEmailOn(parsed.success ? parsed.data : CountryReachSettingsSchema.parse({}), m.purpose)) return null;
    // this email is a link to upload the documents: with none there is nothing to send
    if (m.purpose === 'additional_document' && !m.linkRef && !m.makeLink) return null;

    const purposes = PURPOSE_CONSENT[m.purpose];
    const rows = (await sql<{ address: string }>`
      select substr(contact_key, 3) as address from current_messaging_consent
      where person_id = ${m.personId}::uuid and channel = 'email' and contact_key like 'e:%' and purpose = any (${sql.val(purposes)}::text[]) and status = 'granted'
      group by contact_key having count(*) = ${purposes.length}
      order by contact_key limit 1`.execute(tx)).rows;
    const given = !rows[0] && m.purpose === 'approval_digital_id' && p.given && !(await emailWithdrawn(tx, m.personId, p.given)) && !(await emailStopped(tx, p.given, m.personId)) ? p.given.toLowerCase() : null;
    const address = rows[0]?.address ?? given;
    if (!address) return null;

    const language = m.language ?? p.preferred_language;
    const base = { purpose: m.purpose, countryId: p.country_id, language, householdId: m.householdId, personId: m.personId, invitationId: null, template: m.purpose, vars: { ...m.vars, ...(m.linkRef ? { linkRef: m.linkRef } : {}) } as Record<string, string>, channel: 'email' as Channel, phoneNumberId: null, email: address };
    const type = await this.typeSetting(tx, p.country_id, m.purpose);
    if (!type.enabled) return this.insert(tx, m.idempotencyKey, { ...base, notBefore: null, hold: null, suppress: 'type_disabled' });
    const from = m.notBefore === undefined && m.settleMinutes && type.timing === 'immediate' ? new Date(this.now().getTime() + m.settleMinutes * 60_000) : m.notBefore;
    const s = await this.schedule(tx, p.country_id, type.timing, true, from);
    if (!m.linkRef && m.makeLink) base.vars.linkRef = await m.makeLink();
    return this.insert(tx, m.idempotencyKey, { ...base, notBefore: s.notBefore, hold: s.hold, suppress: null });
  }

  /**
   * An email a System Admin made (0129), sent by staff to one person of a family. Each refusal says what is missing, because a person waits for
   * the answer. No type switch applies: nothing sends it by itself. Consent, the pauses and quiet hours do, and the worker checks them again.
   * Runs in the caller's transaction; the household must already be checked to be in `countryId`.
   */
  async queueTemplateEmail(tx: Kysely<DB>, m: { countryId: string; householdId: string; personId: string; templateId: string }): Promise<FamilyEmailQueued> {
    const ready = (await sql`select 1 from email_templates t where t.id = ${m.templateId}::uuid and not t.hidden
      and exists (select 1 from email_wordings w where w.template_id = t.id and w.in_use_from is not null)`.execute(tx)).rows[0];
    if (!ready) throw new MessagingError('email_template_not_ready', 'This email cannot be sent: it is hidden, or its text is not in use yet. A System Admin can change that in Messages, Message templates.');
    const p = (await sql<{ language: 'ar' | 'en'; settings: unknown; deceased: boolean }>`
      select h.preferred_language as language, c.settings, p.deceased from persons p
      join households h on h.id = p.household_id and h.country_id = p.country_id join countries c on c.id = p.country_id
      where p.id = ${m.personId}::uuid and p.household_id = ${m.householdId}::uuid and p.country_id = ${m.countryId}::uuid`.execute(tx)).rows[0];
    if (!p) throw new MessagingError('person_not_in_household', 'This person is not a member of this family. Reload the page and choose a person from the list.');
    const reach = CountryReachSettingsSchema.safeParse(p.settings);
    if (!reach.success || !familyEmailOn(reach.data, 'custom')) throw new MessagingError('family_email_off', 'Email to families is off in this country, or its wording is not approved yet. Both are set in Countries, Messaging & public, by someone who may change country settings.');
    const address = p.deceased ? undefined : (await sql<{ address: string }>`
      select substr(contact_key, 3) as address from current_messaging_consent
      where person_id = ${m.personId}::uuid and channel = 'email' and contact_key like 'e:%' and purpose = ${CUSTOM_EMAIL_CONSENT} and status = 'granted'
      order by contact_key limit 1`.execute(tx)).rows[0]?.address;
    if (!address || (await emailStopped(tx, address, m.personId))) {
      throw new MessagingError('family_email_no_consent', 'This person has not agreed to get assistance notifications by email, or has stopped them. Record their consent on the family\'s page first.');
    }
    const s = await this.schedule(tx, m.countryId, 'immediate', true);
    const r = await this.insert(tx, `custom_email:${randomUUID()}`, {
      channel: 'email', email: address, purpose: null, countryId: m.countryId, language: p.language, phoneNumberId: null, householdId: m.householdId, personId: m.personId, invitationId: null,
      template: 'custom_email', emailTemplateId: m.templateId, vars: {}, notBefore: s.notBefore, hold: s.hold, suppress: null,
    });
    await sql`select app.audit_business('family_email_sent', null, ${JSON.stringify({ outboxId: r.outboxId, householdId: m.householdId, personId: m.personId, templateId: m.templateId })}::jsonb)`.execute(tx);
    return { outboxId: r.outboxId, waits: s.hold ? 'paused' : s.notBefore ? 'quiet_hours' : null };
  }

  /**
   * An invitation goes to someone who is not a person yet: the consent is the one stored on the invitation (design 12.7),
   * for purpose `invitation`. The row names the invitation and no household or person. This is the WhatsApp/SMS message; the email is
   * `queueInvitationEmail`. An invitation that can go neither way is recorded here, suppressed `no_contact`.
   */
  async queueInvitationMessage(tx: Kysely<DB>, m: InvitationMessage): Promise<QueueResult> {
    const existing = await this.byKey(tx, m.idempotencyKey);
    if (existing) return existing;

    const inv = (await sql<{ country_id: string; phone_number_id: string | null; language: 'ar' | 'en'; status: string; expires_at: Date }>`
      select country_id, phone_number_id, language, status, expires_at from invitations where id = ${m.invitationId}::uuid`.execute(tx)).rows[0];
    if (!inv) throw new MessagingError('consent_person_not_found', 'Invitation not found in the selected country');
    const language = m.language ?? inv.language;
    const base = { purpose: 'invitation' as const, countryId: inv.country_id, language, householdId: null, personId: null, invitationId: m.invitationId, template: 'invitation', vars: { linkRef: `invitation:${m.invitationId}` } as Record<string, string> };
    const none = { channel: 'whatsapp' as Channel, notBefore: null, hold: null, phoneNumberId: inv.phone_number_id };

    if (['cancelled', 'expired'].includes(inv.status) || inv.expires_at.getTime() <= this.now().getTime()) return this.insert(tx, m.idempotencyKey, { ...base, ...none, suppress: 'invitation_closed' });
    if (!inv.phone_number_id) return this.insert(tx, m.idempotencyKey, { ...base, ...none, suppress: 'no_contact' });

    const granted = (await sql<{ purposes: string[]; channels: string[] }>`select purposes, channels from invitation_consents where invitation_id = ${m.invitationId}::uuid`.execute(tx)).rows[0];
    const channel = granted?.purposes.includes('invitation') ? PHONE_CHANNELS.find((c) => granted.channels.includes(c)) : undefined;
    if (!channel) return this.insert(tx, m.idempotencyKey, { ...base, ...none, suppress: 'no_consent' });

    const plan = await this.plan(tx, inv.country_id, 'invitation', language, channel);
    if (plan.suppress) return this.insert(tx, m.idempotencyKey, { ...base, ...none, channel, suppress: plan.suppress });
    return this.insert(tx, m.idempotencyKey, { ...base, channel, phoneNumberId: inv.phone_number_id, notBefore: plan.schedule.notBefore, hold: plan.schedule.hold, suppress: null });
  }

  /**
   * The invitation by email, beside the phone message or alone: where the country sends family emails and the invitation's consent covers
   * email. Null when it does not go by email (nothing is recorded).
   */
  async queueInvitationEmail(tx: Kysely<DB>, m: InvitationMessage): Promise<QueueResult | null> {
    const existing = await this.byKey(tx, m.idempotencyKey);
    if (existing) return existing;
    const inv = (await sql<{ country_id: string; email: string | null; language: 'ar' | 'en'; settings: unknown; ok: boolean }>`
      select i.country_id, i.email::text as email, i.language, c.settings,
             exists (select 1 from invitation_consents k where k.invitation_id = i.id and 'invitation' = any (k.purposes) and 'email' = any (k.channels)) as ok
      from invitations i join countries c on c.id = i.country_id where i.id = ${m.invitationId}::uuid`.execute(tx)).rows[0];
    if (!inv) throw new MessagingError('consent_person_not_found', 'Invitation not found in the selected country');
    const parsed = CountryReachSettingsSchema.safeParse(inv.settings);
    if (!inv.email || !inv.ok || !familyEmailOn(parsed.success ? parsed.data : CountryReachSettingsSchema.parse({}), 'invitation')) return null;
    const base = {
      purpose: 'invitation' as const, countryId: inv.country_id, language: m.language ?? inv.language, householdId: null, personId: null, invitationId: m.invitationId,
      template: 'invitation', vars: { linkRef: `invitation:${m.invitationId}` } as Record<string, string>, channel: 'email' as Channel, phoneNumberId: null, email: inv.email,
    };
    const type = await this.typeSetting(tx, inv.country_id, 'invitation');
    if (!type.enabled) return this.insert(tx, m.idempotencyKey, { ...base, notBefore: null, hold: null, suppress: 'type_disabled' });
    // as a STOP on a phone number: an invitation never overrides it
    if (await emailStopped(tx, inv.email, null)) return this.insert(tx, m.idempotencyKey, { ...base, notBefore: null, hold: null, suppress: 'no_consent' });
    const s = await this.schedule(tx, inv.country_id, type.timing, true);
    return this.insert(tx, m.idempotencyKey, { ...base, notBefore: s.notBefore, hold: s.hold, suppress: null });
  }

  /**
   * "Send a test message" (System Admin, `messaging_settings`): one message through the outbox, to the number the admin types, for
   * the country's own template and sender. No household, no consent check (the admin's explicit `confirm` is the authorization),
   * no quiet hours; the global and country pauses, the hourly cap and the budget apply like any message. The row is a `staff`
   * row with `template = 'test_message'` whose recipient is the admin. Without `confirm: true` nothing is written.
   */
  async sendTestMessage(actor: RequestCtx, input: MessagingTestMessageInput): Promise<{ outboxId: string; held: boolean }> {
    await requireMessagingSettings(this.db, actor);
    if (input.confirm !== true) throw new MessagingError('confirm_required', 'A test message needs confirm: true.');
    if (!actor.countryIds.includes(input.countryId)) throw new MessagingError('mapping_country_unknown', 'That country is not among the countries you are working in.');
    return withTx(actor, async (tx) => {
      let language: 'ar' | 'en' | null = null;
      let refused: SuppressReason = 'no_mapping';
      for (const l of ['ar', 'en'] as const) {
        const s = await this.mappingProblem(tx, input.countryId, input.purpose, l, input.channel);
        if (!s) { language = l; break; }
        if (s === 'template_not_approved') refused = s;
      }
      if (!language) throw new MessagingError('test_message_unusable', `No usable template for ${input.purpose}: ${refused}.`, { reason: refused });

      await sql`insert into phone_numbers (e164) values (${input.number}) on conflict (e164) do nothing`.execute(tx);
      const phoneId = (await sql<{ id: string }>`select id from phone_numbers where e164 = ${input.number}`.execute(tx)).rows[0]!.id;
      const { hold } = await this.schedule(tx, input.countryId, 'immediate', false);
      const ins = await sql<{ id: string }>`
        insert into outbox_messages (idempotency_key, channel, recipient_kind, recipient_user_id, template, vars, status, purpose, country_id, language,
                                     contact_kind, phone_number_id, hold_reason)
        values (${`test:${randomUUID()}`}, ${input.channel}, 'staff', ${actor.userId}::uuid, 'test_message', '{}'::jsonb, 'queued', ${input.purpose},
                ${input.countryId}::uuid, ${language}, 'phone', ${phoneId}::uuid, ${hold})
        returning id`.execute(tx);
      const outboxId = ins.rows[0]!.id;
      await sql`select app.audit_business('messaging_test_message', null, ${JSON.stringify({ countryId: input.countryId, purpose: input.purpose, channel: input.channel, outboxId })}::jsonb)`.execute(tx);
      if (!hold) await this.notify.queueHouseholdSend(tx, outboxId);
      return { outboxId, held: hold !== null };
    });
  }

  /**
   * A staff free-text answer to one of the family's replies (Task 7). It goes to the number and on the channel of that reply, from the
   * country's sender for the channel, as a `free_text` row with no purpose. It may go only inside 24 hours of the family's last message from
   * that number (WhatsApp's service window; the worker checks again when it sends). Like staff's "send again" it is manual: no type switch,
   * no 24-hour same-template guard, and quiet hours only warn; STOP, the pauses, the budget and the staging allowlist still apply.
   * Runs in the caller's transaction; the household must already be checked to be in `countryId`. Audited without the text.
   */
  async queueReply(tx: Kysely<DB>, r: { countryId: string; householdId: string; inboundId: string; body: string }): Promise<{ outboxId: string; quietHoursWarning: boolean; segments: number }> {
    const inbound = (await sql<{ channel: 'whatsapp' | 'sms'; from_e164: string; person_id: string | null; phone_id: string | null; language: 'ar' | 'en' }>`
      select m.channel, m.from_e164, m.person_id, pn.id as phone_id, h.preferred_language as language
      from inbound_messages m
      join households h on h.id = m.household_id and h.country_id = m.country_id
      left join phone_numbers pn on pn.e164 = m.from_e164
      where m.id = ${r.inboundId}::bigint and m.household_id = ${r.householdId}::uuid and m.country_id = ${r.countryId}::uuid`.execute(tx)).rows[0];
    if (!inbound?.phone_id || (inbound.channel !== 'whatsapp' && inbound.channel !== 'sms')) {
      throw new MessagingError('message_not_found', 'That reply is not on this household\'s thread. Reload the profile and answer a reply shown there.');
    }
    const now = this.now();
    const last = (await sql<{ at: Date | null }>`select max(received_at) as at from inbound_messages
      where country_id = ${r.countryId}::uuid and from_e164 = ${inbound.from_e164} and household_id is not null`.execute(tx)).rows[0]?.at ?? null;
    if (!last || now.getTime() - last.getTime() > REPLY_WINDOW_MS) {
      throw new MessagingError('reply_window_closed', 'The family\'s last message on this number was more than 24 hours ago. Only an approved template can be sent now.');
    }
    const stopped = (await sql<{ s: boolean }>`select app.messaging_number_stopped(${inbound.phone_id}::uuid, ${inbound.channel}) as s`.execute(tx)).rows[0];
    if (stopped?.s === true) throw new MessagingError('number_opted_out', 'This number replied STOP. It can\'t be messaged until it sends START.');

    const { hold } = await this.schedule(tx, r.countryId, 'immediate', false);
    const key = `reply:${r.inboundId}:${createHash('sha256').update(r.body).digest('hex')}`;
    const ins = await sql<{ id: string }>`
      insert into outbox_messages (idempotency_key, channel, recipient_kind, template, vars, status, purpose, country_id, language, contact_kind,
                                   phone_number_id, household_id, person_id, hold_reason, body)
      values (${key}, ${inbound.channel}, 'household', 'free_text', '{}'::jsonb, 'queued', null, ${r.countryId}::uuid, ${inbound.language}, 'phone',
              ${inbound.phone_id}::uuid, ${r.householdId}::uuid, ${inbound.person_id}::uuid, ${hold}, ${r.body})
      on conflict (idempotency_key) do nothing
      returning id`.execute(tx);
    if (ins.rows.length === 0) {
      // the same text to the same reply again (a double click): the first one stands
      const first = (await sql<{ id: string }>`select id from outbox_messages where idempotency_key = ${key}`.execute(tx)).rows[0]!;
      const cc = (await sql<{ time_zone: string; settings: unknown }>`select time_zone, settings from countries where id = ${r.countryId}::uuid`.execute(tx)).rows[0]!;
      return { outboxId: first.id, quietHoursWarning: this.quietNow(cc.time_zone, cc.settings), segments: inbound.channel === 'sms' ? smsSegments(r.body) : 1 };
    }
    const outboxId = ins.rows[0]!.id;
    await sql`select app.audit_business('reply_sent', null, ${JSON.stringify({ outboxId, householdId: r.householdId, channel: inbound.channel, length: r.body.length })}::jsonb)`.execute(tx);
    if (!hold) await this.notify.queueHouseholdSend(tx, outboxId);

    const c = (await sql<{ time_zone: string; settings: unknown }>`select time_zone, settings from countries where id = ${r.countryId}::uuid`.execute(tx)).rows[0]!;
    return { outboxId, quietHoursWarning: this.quietNow(c.time_zone, c.settings), segments: inbound.channel === 'sms' ? smsSegments(r.body) : 1 };
  }

  /** Whether it is quiet hours now in this country (its time zone and quiet hours setting). */
  quietNow(timeZone: string, settings: unknown): boolean {
    const s = CountryReachSettingsSchema.safeParse(settings);
    const reach = s.success ? s.data : CountryReachSettingsSchema.parse({});
    return quietUntil(this.now(), timeZone, reach.quietStart, reach.quietEnd) !== null;
  }

  /**
   * Cancels the messages under a key prefix (call 2) that have not been claimed yet: only `queued` rows. The worker's claim
   * (`queued` -> `processing` in one update) and this update exclude each other, so a message is either cancelled or sent, never both.
   * Returns how many were cancelled.
   */
  async cancelUnsent(tx: Kysely<DB>, prefix: string, reason: CancelReason): Promise<number> {
    const r = await sql`update outbox_messages set status = 'suppressed', suppress_reason = ${reason}, hold_reason = null, updated_at = now()
      where status = 'queued' and left(idempotency_key, length(${prefix})) = ${prefix}`.execute(tx);
    return Number(r.numAffectedRows ?? 0);
  }

  /** Whether the country sends this message type at all (its saved switch, else the code default). */
  async typeEnabled(tx: Kysely<DB>, countryId: string, purpose: MessagePurpose): Promise<boolean> {
    return (await this.typeSetting(tx, countryId, purpose)).enabled;
  }

  // ---- shared steps

  private async byKey(tx: Kysely<DB>, key: string): Promise<QueueResult | null> {
    const r = (await sql<{ id: string; status: string; suppress_reason: SuppressReason | null }>`
      select id, status, suppress_reason from outbox_messages where idempotency_key = ${key}`.execute(tx)).rows[0];
    return r ? this.result(r.id, r.status, r.suppress_reason) : null;
  }

  private result(id: string, status: string, reason: SuppressReason | null): QueueResult {
    // A row the worker already moved on (processing, sent, ...) still answers for the same event: it is not "queued" any more, but nothing new was made.
    return status === 'suppressed' ? { outboxId: id, status: 'suppressed', reason: reason ?? undefined } : { outboxId: id, status: 'queued' };
  }

  private async insert(tx: Kysely<DB>, key: string, r: Row): Promise<QueueResult> {
    const phone = r.phoneNumberId !== null;
    const email = r.email ?? null;
    const ins = await sql<{ id: string }>`
      insert into outbox_messages (idempotency_key, channel, recipient_kind, template, vars, status, purpose, country_id, language, contact_kind,
                                   phone_number_id, email, household_id, person_id, invitation_id, not_before, hold_reason, suppress_reason, email_template_id)
      values (${key}, ${r.channel}, 'household', ${r.template}, ${JSON.stringify(r.vars)}::jsonb, ${r.suppress ? 'suppressed' : 'queued'}, ${r.purpose},
              ${r.countryId}::uuid, ${r.language}, ${phone ? 'phone' : email ? 'email' : null}, ${r.phoneNumberId}::uuid, ${email}::citext, ${r.householdId}::uuid, ${r.personId}::uuid,
              ${r.invitationId}::uuid, ${r.notBefore}::timestamptz, ${r.hold}, ${r.suppress}, ${r.emailTemplateId ?? null}::uuid)
      on conflict (idempotency_key) do nothing
      returning id`.execute(tx);
    const created = ins.rows[0];
    if (!created) return (await this.byKey(tx, key))!; // a concurrent queue with the same key won
    if (!r.suppress && !r.hold && r.notBefore === null) await (r.channel === 'email' ? this.notify.queueFamilyEmail(tx, created.id) : this.notify.queueHouseholdSend(tx, created.id));
    return r.suppress ? { outboxId: created.id, status: 'suppressed', reason: r.suppress } : { outboxId: created.id, status: 'queued' };
  }

  /** Every check that can say "never" for this country, purpose, language and channel; when none does, the schedule (timing, quiet hours, pause). */
  private async plan(tx: Kysely<DB>, countryId: string, purpose: MessagePurpose, language: 'ar' | 'en', channel: PhoneChannel, from?: Date | null):
    Promise<{ suppress: SuppressReason; schedule?: undefined } | { suppress?: undefined; schedule: Schedule }> {
    const type = await this.typeSetting(tx, countryId, purpose);
    if (!type.enabled) return { suppress: 'type_disabled' };
    const problem = await this.mappingProblem(tx, countryId, purpose, language, channel);
    if (problem) return { suppress: problem };
    return { schedule: await this.schedule(tx, countryId, type.timing, true, from) };
  }

  /**
   * The type's switch and its send timing: the saved row, else the code defaults (call 1: the 4c types start off). A reminder's
   * "days before" timing places its date (the reminder planner), not the send moment, so here it is sent as soon as it is due.
   */
  private async typeSetting(tx: Kysely<DB>, countryId: string, purpose: MessagePurpose): Promise<{ enabled: boolean; timing: MessageTiming }> {
    const row = (await sql<{ enabled: boolean; timing: TypeTiming }>`select enabled, timing from messaging_type_settings where country_id = ${countryId}::uuid and purpose = ${purpose}`.execute(tx)).rows[0];
    const timing = row?.timing ?? purposeDefaultTiming(purpose);
    return { enabled: row ? row.enabled : purposeDefaultEnabled(purpose), timing: (MESSAGE_TIMINGS as readonly string[]).includes(timing) ? timing as MessageTiming : 'immediate' };
  }

  private async mappingProblem(tx: Kysely<DB>, countryId: string, purpose: MessagePurpose, language: 'ar' | 'en', channel: PhoneChannel): Promise<'no_mapping' | 'template_not_approved' | null> {
    const m = (await sql<{ whatsapp_state: string }>`
      select t.whatsapp_state from messaging_mappings m join twilio_templates t on t.content_sid = m.content_sid
      where m.country_id = ${countryId}::uuid and m.purpose = ${purpose} and m.language = ${language}`.execute(tx)).rows[0];
    if (!m) return 'no_mapping';
    // WhatsApp needs Meta's approval; an SMS only needs the template to still exist in Twilio.
    const usable = channel === 'whatsapp' ? m.whatsapp_state === 'approved' : m.whatsapp_state !== 'missing';
    return usable ? null : 'template_not_approved';
  }

  /** When the message may go: the type's timing, then past quiet hours (country time zone); held while either pause is on or the country is locked. */
  private async schedule(tx: Kysely<DB>, countryId: string, timing: MessageTiming, quiet: boolean, from?: Date | null): Promise<Schedule> {
    const c = (await sql<{ time_zone: string; settings: unknown; locked: boolean }>`select time_zone, settings, locked_at is not null as locked from countries where id = ${countryId}::uuid`.execute(tx)).rows[0]!;
    const g = (await sql<{ global_paused: boolean }>`select global_paused from messaging_config where id = 1`.execute(tx)).rows[0];
    const s = CountryReachSettingsSchema.safeParse(c.settings);
    const reach = s.success ? s.data : CountryReachSettingsSchema.parse({});
    const now = this.now();
    let at = now;
    if (from !== undefined) at = from && from.getTime() > now.getTime() ? from : now; // the caller's own moment replaces the timing
    else if (timing === 'one_hour') at = new Date(now.getTime() + 3_600_000);
    else if (timing === 'next_morning') at = nextMorning(now, c.time_zone);
    if (quiet) at = quietUntil(at, c.time_zone, reach.quietStart, reach.quietEnd) ?? at;
    return { notBefore: at.getTime() === now.getTime() ? null : at, hold: g?.global_paused !== false || reach.messagingPaused || c.locked ? 'paused' : null };
  }

  /** The "Needs review" item for a household whose message cannot go out; one open item per household. */
  private async openReviewItem(tx: Kysely<DB>, countryId: string, householdId: string, personId: string): Promise<void> {
    await sql`insert into review_items (country_id, kind, household_id, person_id)
      values (${countryId}::uuid, 'message_problem', ${householdId}::uuid, ${personId}::uuid) on conflict do nothing`.execute(tx);
  }
}
