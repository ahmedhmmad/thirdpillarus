import { Injectable } from '@nestjs/common';
import { sql, type Kysely } from 'kysely';
import { type Channel, type ConsentPurpose, type ConsentSource, type ConsentStatus, type RecordMessagingConsentInput } from '@bms/shared';
import type { DB } from '../../platform/db';
import { withTx, type RequestCtx } from '../../platform/tx';
import { MessagingError } from './messaging.errors';

export type ContactRef = { phoneNumberId: string } | { email: string };

export interface ConsentEventInput {
  personId: string;
  contact: ContactRef;
  status: ConsentStatus;
  purposes: ConsentPurpose[];
  channels: Channel[];
  source: ConsentSource;
  wordingVersion?: string | null;
  recordedBy?: string | null;
  /** The day the person consented, only when known; never invented. */
  consentedOn?: string | null;
  evidence?: Record<string, unknown> | null;
  batchId?: string | null;
  invitationId?: string | null;
  stopEventId?: string | null;
  /** Set by copyInvitationConsent and for a registration signed earlier on a phone: an event carries the time the consent was first given. */
  recordedAt?: Date;
}

export interface CurrentConsent {
  contactKey: string;
  channel: Channel;
  purpose: ConsentPurpose;
  status: ConsentStatus;
  eventId: string;
  source: ConsentSource;
  recordedAt: Date;
}

/** Contact-point key as the `current_messaging_consent` view builds it: `p:<phone id>` or `e:<lowercased email>`. */
export const contactKey = (c: ContactRef): string => ('phoneNumberId' in c ? `p:${c.phoneNumberId}` : `e:${c.email.toLowerCase()}`);

const PHONE_CHANNELS: readonly Channel[] = ['whatsapp', 'sms'];

/**
 * The messaging consent log (design 5.5). Events are only ever appended; what is in force is the `current_messaging_consent` view
 * (the same rule as the pure `resolveConsent` in @bms/messaging). STOP and START follow design 12.6.
 */
@Injectable()
export class ConsentService {
  /** Appends one event and returns its id. The person's country comes from the person row (RLS bounds it to the session's countries). */
  async record(tx: Kysely<DB>, e: ConsentEventInput): Promise<string> {
    const p = await sql<{ country_id: string }>`select country_id from persons where id = ${e.personId}::uuid`.execute(tx);
    if (!p.rows[0]) throw new MessagingError('consent_person_not_found', 'Person not found in the selected country');
    return this.insert(tx, p.rows[0].country_id, e);
  }

  private async insert(tx: Kysely<DB>, countryId: string, e: ConsentEventInput): Promise<string> {
    const phone = 'phoneNumberId' in e.contact ? e.contact.phoneNumberId : null;
    const email = 'email' in e.contact ? e.contact.email : null;
    const r = await sql<{ id: string }>`
      insert into messaging_consents (country_id, person_id, phone_number_id, email, status, purposes, channels, source, wording_version,
                                      recorded_by, recorded_at, consented_on, evidence, batch_id, invitation_id, stop_event_id)
      values (${countryId}::uuid, ${e.personId}::uuid, ${phone}::uuid, ${email}::citext, ${e.status}, ${e.purposes}::text[], ${e.channels}::text[], ${e.source},
              ${e.wordingVersion ?? null}, coalesce(${e.recordedBy ?? null}::uuid, app.setting_uuid('app.user_id')), coalesce(${e.recordedAt ?? null}::timestamptz, now()),
              ${e.consentedOn ?? null}::date, ${e.evidence ? JSON.stringify(e.evidence) : null}::jsonb, ${e.batchId ?? null}::uuid,
              ${e.invitationId ?? null}::uuid, ${e.stopEventId ?? null}::bigint)
      returning id::text`.execute(tx);
    return r.rows[0]!.id;
  }

  /** What is in force for the person: one row per (contact point, channel, purpose) that has any event. */
  async current(tx: Kysely<DB>, personId: string): Promise<CurrentConsent[]> {
    const r = await sql<{ contact_key: string; channel: Channel; purpose: ConsentPurpose; status: ConsentStatus; event_id: string; source: ConsentSource; recorded_at: Date }>`
      select v.contact_key, v.channel, v.purpose, v.status, v.event_id::text as event_id, c.source, c.recorded_at
      from current_messaging_consent v join messaging_consents c on c.id = v.event_id
      where v.person_id = ${personId}::uuid
      order by v.contact_key, v.channel, v.purpose`.execute(tx);
    return r.rows.map((x) => ({ contactKey: x.contact_key, channel: x.channel, purpose: x.purpose, status: x.status, eventId: x.event_id, source: x.source, recordedAt: x.recorded_at }));
  }

  /** True only when the newest event for exactly this (person, contact point, channel, purpose) is a grant. */
  async canSend(tx: Kysely<DB>, t: { personId: string; contactKey: string; channel: Channel; purpose: ConsentPurpose }): Promise<boolean> {
    const r = await sql<{ status: ConsentStatus }>`
      select status from current_messaging_consent
      where person_id = ${t.personId}::uuid and contact_key = ${t.contactKey} and channel = ${t.channel} and purpose = ${t.purpose}`.execute(tx);
    return r.rows[0]?.status === 'granted';
  }

  /**
   * Whether the number stopped this channel after `since` and has not restarted it. A STOP is written for the people on the number at that
   * moment, so a person registered later has no event of it. One that only another country holds counts as later: its time is not visible here.
   */
  async stoppedSince(tx: Kysely<DB>, phoneNumberId: string, channel: Channel, since: Date): Promise<boolean> {
    const r = await sql<{ s: boolean }>`
      select app.messaging_number_stopped(${phoneNumberId}::uuid, ${channel})
             and coalesce((select max(c.recorded_at) from messaging_consents c
                           where c.phone_number_id = ${phoneNumberId}::uuid and ${channel} = any (c.channels) and c.source = 'stop_reply'), 'infinity') > ${since}::timestamptz as s`.execute(tx);
    return r.rows[0]!.s;
  }

  // ---- STOP and START (design 12.6)
  // A webhook has no staff session, and row-level security is country-scoped: a number shared by persons of two countries would be partly
  // invisible. The rules therefore run in the database (migration 0059, definer functions app.messaging_stop / app.messaging_start), which see
  // every person on the number and write each event with that person's own country.

  /** STOP on a channel withdraws every purpose of that channel not already withdrawn, for everyone on the number. The link a later START uses is the STOP event itself. A repeated STOP writes nothing. */
  async applyStop(tx: Kysely<DB>, a: { e164: string; channel: 'whatsapp' | 'sms' }): Promise<{ stopEventIds: string[]; personIds: string[] }> {
    const r = await sql<{ out_person: string; out_event: string | null }>`select out_person, out_event::text from app.messaging_stop(${a.e164}, ${a.channel})`.execute(tx);
    return { stopEventIds: r.rows.flatMap((x) => (x.out_event ? [x.out_event] : [])), personIds: r.rows.map((x) => x.out_person) };
  }

  /**
   * START restores, for the one person on the number, only the tuples the latest STOP withdrew: granted just before it and not changed since.
   * With two or more people on the number nothing is restored; a `start_shared_number` exception asks staff whom it applies to.
   */
  async applyStart(tx: Kysely<DB>, a: { e164: string; channel: 'whatsapp' | 'sms' }): Promise<{ restored: number } | { exceptionId: string }> {
    const r = (await sql<{ out_restored: number; out_exception: string | null }>`select out_restored, out_exception from app.messaging_start(${a.e164}, ${a.channel})`.execute(tx)).rows[0];
    if (r?.out_exception) return { exceptionId: r.out_exception };
    return { restored: r?.out_restored ?? 0 };
  }

  // ---- invitations (design 12.7)

  /**
   * Copies the consent stored on an invitation to the person whose contact point matches it, as events with the original time, staff,
   * wording and scope, linked to the invitation. Channels are cut to those that fit each contact point; purposes are never added.
   * A channel the number has STOPped (and not restarted) is never copied: an invitation does not override a STOP.
   * Returns the contact points handled (events written, or withheld by a STOP): 0 when no contact of the person matches (staff then see "Invitation consent not matched") or it was copied already.
   */
  async copyInvitationConsent(tx: Kysely<DB>, invitationId: string, personId: string): Promise<number> {
    const inv = await sql<{ phone_number_id: string | null; email: string | null; purposes: ConsentPurpose[]; channels: Channel[]; source: ConsentSource; wording_version: string; recorded_by: string | null; recorded_at: Date }>`
      select i.phone_number_id, i.email::text as email, c.purposes, c.channels, c.source, c.wording_version, c.recorded_by, c.recorded_at
      from invitations i join invitation_consents c on c.invitation_id = i.id where i.id = ${invitationId}::uuid`.execute(tx);
    const i = inv.rows[0];
    if (!i) return 0;
    const done = await sql`select 1 from messaging_consents where invitation_id = ${invitationId}::uuid and person_id = ${personId}::uuid limit 1`.execute(tx);
    if (done.rows.length > 0) return 0;
    const p = await sql<{ country_id: string }>`select country_id from persons where id = ${personId}::uuid`.execute(tx);
    if (!p.rows[0]) return 0;
    const own = await sql<{ phone_number_id: string | null; email: string | null }>`
      select phone_number_id, email::text as email from person_contacts where person_id = ${personId}::uuid`.execute(tx);
    const targets: Array<{ contact: ContactRef; channels: Channel[] }> = [];
    if (i.phone_number_id && own.rows.some((c) => c.phone_number_id === i.phone_number_id)) {
      targets.push({ contact: { phoneNumberId: i.phone_number_id }, channels: i.channels.filter((c) => PHONE_CHANNELS.includes(c)) });
    }
    if (i.email && own.rows.some((c) => c.email?.toLowerCase() === i.email!.toLowerCase())) {
      targets.push({ contact: { email: i.email }, channels: i.channels.filter((c) => c === 'email') });
    }
    let written = 0;
    for (const t of targets) {
      if ('phoneNumberId' in t.contact) {
        const phoneId = t.contact.phoneNumberId;
        const kept: Channel[] = [];
        for (const ch of t.channels) {
          const stopped = (await sql<{ s: boolean | null }>`select app.messaging_number_stopped(${phoneId}::uuid, ${ch}) as s`.execute(tx)).rows[0]?.s === true;
          if (!stopped) kept.push(ch);
        }
        if (kept.length < t.channels.length && kept.length === 0) written += 1; // handled: the STOP withheld it
        t.channels = kept;
      }
      if (t.channels.length === 0) continue;
      await this.insert(tx, p.rows[0].country_id, {
        personId, contact: t.contact, status: 'granted', purposes: i.purposes, channels: t.channels, source: i.source, wordingVersion: i.wording_version,
        recordedBy: i.recorded_by, recordedAt: i.recorded_at, invitationId,
      });
      written += 1;
    }
    return written;
  }

  // ---- staff API

  async currentFor(ctx: RequestCtx, countryId: string, personId: string): Promise<CurrentConsent[]> {
    return withTx(ctx, async (tx) => {
      await this.requirePerson(tx, countryId, personId);
      return this.current(tx, personId);
    });
  }

  /**
   * A grant is `staff_recorded`; a withdrawal is `staff_withdrawal` and needs a reason. The contact point must already be the person's: a new one starts
   * with no consent. An email is theirs when it was given on the application or the consent log has it for them (no contact row holds one). */
  async recordFor(ctx: RequestCtx, countryId: string, personId: string, input: RecordMessagingConsentInput): Promise<{ eventId: string }> {
    if (input.status === 'withdrawn' && !input.reason) {
      throw new MessagingError('reason_required', 'A withdrawal of messaging consent needs a reason');
    }
    return withTx(ctx, async (tx) => {
      await this.requirePerson(tx, countryId, personId);
      const contact: ContactRef = 'phoneNumberId' in input.contact ? { phoneNumberId: input.contact.phoneNumberId } : { email: input.contact.email };
      const own = await ('phoneNumberId' in contact
        ? sql`select 1 from person_contacts where person_id = ${personId}::uuid and phone_number_id = ${contact.phoneNumberId}::uuid limit 1`
        : sql`
          select 1 from persons where id = ${personId}::uuid and lower(trim(details ->> 'email')) = ${contact.email.toLowerCase()}
          union all select 1 from messaging_consents where person_id = ${personId}::uuid and lower(email::text) = ${contact.email.toLowerCase()}
          union all select 1 from person_contacts where person_id = ${personId}::uuid and lower(email::text) = ${contact.email.toLowerCase()}
          limit 1`).execute(tx);
      if (own.rows.length === 0) throw new MessagingError('consent_contact_not_on_person', 'That contact point is not one of the person\'s');
      const fits = (c: Channel) => ('phoneNumberId' in contact ? PHONE_CHANNELS.includes(c) : c === 'email');
      if (!input.channels.every(fits)) {
        throw new MessagingError('consent_channel_mismatch', 'The channels do not fit the contact point', { channels: input.channels.join(', ') });
      }
      const eventId = await this.insert(tx, countryId, {
        personId, contact, status: input.status, purposes: input.purposes, channels: input.channels,
        source: input.status === 'granted' ? 'staff_recorded' : 'staff_withdrawal',
        wordingVersion: input.wordingVersion ?? null, recordedBy: ctx.userId, consentedOn: input.consentedOn ?? null,
        evidence: input.reason ? { reason: input.reason } : null,
      });
      return { eventId };
    });
  }

  private async requirePerson(tx: Kysely<DB>, countryId: string, personId: string): Promise<void> {
    const r = await sql`select 1 from persons where id = ${personId}::uuid and country_id = ${countryId}::uuid`.execute(tx);
    if (r.rows.length === 0) throw new MessagingError('consent_person_not_found', 'Person not found in the selected country');
  }
}
