import { Injectable } from '@nestjs/common';
import { sql, type Kysely } from 'kysely';
import { CONSENT_PURPOSES, type Channel, type ConsentPurpose, type ConsentSource, type ConsentStatus, type RecordMessagingConsentInput } from '@bms/shared';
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
  /** Only copyInvitationConsent sets it: an event carries the time the consent was first given. */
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

/** A person on a phone number, found through their contacts or the consent events already written for the number. */
interface PersonOnNumber { personId: string; countryId: string }

interface TupleEvent { id: bigint; recordedAt: Date; status: ConsentStatus; source: ConsentSource; purposes: ConsentPurpose[] }

const after = (a: { id: bigint; recordedAt: Date }, b: { id: bigint; recordedAt: Date }) => {
  const d = a.recordedAt.getTime() - b.recordedAt.getTime();
  return d !== 0 ? d > 0 : a.id > b.id;
};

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

  // ---- STOP and START (design 12.6)

  /** STOP on a channel withdraws every purpose of that channel not already withdrawn, for everyone on the number. The link a later START uses is the STOP event itself. */
  async applyStop(tx: Kysely<DB>, a: { e164: string; channel: 'whatsapp' | 'sms' }): Promise<{ stopEventIds: string[]; personIds: string[] }> {
    const phoneId = await this.phoneId(tx, a.e164);
    if (!phoneId) return { stopEventIds: [], personIds: [] };
    const people = await this.peopleOnNumber(tx, phoneId);
    const stopEventIds: string[] = [];
    for (const p of people) {
      // Tuples already withdrawn get no event: a repeated STOP is a no-op, so the first STOP stays the one a START reverses.
      const events = await this.tupleEvents(tx, p.personId, phoneId, a.channel);
      const purposes = CONSENT_PURPOSES.filter((purpose) => {
        const newest = events.filter((e) => e.purposes.includes(purpose)).reduce<TupleEvent | undefined>((m, e) => (!m || after(e, m) ? e : m), undefined);
        return newest?.status !== 'withdrawn';
      });
      if (purposes.length === 0) continue;
      stopEventIds.push(
        await this.insert(tx, p.countryId, {
          personId: p.personId, contact: { phoneNumberId: phoneId }, status: 'withdrawn', purposes, channels: [a.channel], source: 'stop_reply',
        }),
      );
    }
    return { stopEventIds, personIds: people.map((p) => p.personId) };
  }

  /**
   * START restores, for the one person on the number, only the tuples the latest STOP withdrew: granted just before it and not changed since.
   * With two or more people on the number nothing is restored; a `start_shared_number` exception asks staff whom it applies to.
   */
  async applyStart(tx: Kysely<DB>, a: { e164: string; channel: 'whatsapp' | 'sms' }): Promise<{ restored: number } | { exceptionId: string }> {
    const phoneId = await this.phoneId(tx, a.e164);
    if (!phoneId) return { restored: 0 };
    const people = await this.peopleOnNumber(tx, phoneId);
    if (people.length === 0) return { restored: 0 };
    if (people.length > 1) {
      const ex = await sql<{ id: string }>`
        insert into consent_exceptions (country_id, kind, phone_number_id, detail)
        values (${people[0]!.countryId}::uuid, 'start_shared_number', ${phoneId}::uuid, ${JSON.stringify({ channel: a.channel, personIds: people.map((p) => p.personId) })}::jsonb)
        returning id`.execute(tx);
      return { exceptionId: ex.rows[0]!.id };
    }
    const person = people[0]!;
    const events = await this.tupleEvents(tx, person.personId, phoneId, a.channel);
    const stop = events.filter((e) => e.source === 'stop_reply' && e.status === 'withdrawn').reduce<TupleEvent | undefined>((m, e) => (!m || after(e, m) ? e : m), undefined);
    if (!stop) return { restored: 0 };
    const restorable = CONSENT_PURPOSES.filter((purpose) => {
      const forPurpose = events.filter((e) => e.purposes.includes(purpose));
      const newest = forPurpose.reduce<TupleEvent | undefined>((m, e) => (!m || after(e, m) ? e : m), undefined);
      if (newest?.id !== stop.id) return false; // changed after the STOP (a staff withdrawal or a new grant)
      const before = forPurpose.filter((e) => after(stop, e)).reduce<TupleEvent | undefined>((m, e) => (!m || after(e, m) ? e : m), undefined);
      return before?.status === 'granted'; // never granted, or already withdrawn before the STOP, stays as it is
    });
    if (restorable.length === 0) return { restored: 0 };
    await this.insert(tx, person.countryId, {
      personId: person.personId, contact: { phoneNumberId: phoneId }, status: 'granted', purposes: restorable, channels: [a.channel], source: 'start_reply', stopEventId: String(stop.id),
    });
    return { restored: restorable.length };
  }

  /** Every event of the person on the number that names this channel, with its purposes. */
  private async tupleEvents(tx: Kysely<DB>, personId: string, phoneId: string, channel: Channel): Promise<TupleEvent[]> {
    const r = await sql<{ id: string; recorded_at: Date; status: ConsentStatus; source: ConsentSource; purposes: ConsentPurpose[] }>`
      select id::text, recorded_at, status, source, purposes from messaging_consents
      where person_id = ${personId}::uuid and phone_number_id = ${phoneId}::uuid and ${channel} = any (channels)`.execute(tx);
    return r.rows.map((x) => ({ id: BigInt(x.id), recordedAt: x.recorded_at, status: x.status, source: x.source, purposes: x.purposes }));
  }

  private async phoneId(tx: Kysely<DB>, e164: string): Promise<string | null> {
    const r = await sql<{ id: string }>`select id from phone_numbers where e164 = ${e164}`.execute(tx);
    return r.rows[0]?.id ?? null;
  }

  private async peopleOnNumber(tx: Kysely<DB>, phoneId: string): Promise<PersonOnNumber[]> {
    const r = await sql<{ person_id: string; country_id: string }>`
      select distinct person_id, country_id from (
        select person_id, country_id from person_contacts where phone_number_id = ${phoneId}::uuid
        union all
        select person_id, country_id from messaging_consents where phone_number_id = ${phoneId}::uuid and person_id is not null
      ) x order by person_id`.execute(tx);
    return r.rows.map((x) => ({ personId: x.person_id, countryId: x.country_id }));
  }

  // ---- invitations (design 12.7)

  /**
   * Copies the consent stored on an invitation to the person whose contact point matches it, as events with the original time, staff,
   * wording and scope, linked to the invitation. Channels are cut to those that fit each contact point; purposes are never added.
   * Returns the events written: 0 when no contact of the person matches (staff then see "Invitation consent not matched") or it was copied already.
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

  /** A grant is `staff_recorded`; a withdrawal is `staff_withdrawal` and needs a reason. The contact point must already be the person's: a new one starts with no consent. */
  async recordFor(ctx: RequestCtx, countryId: string, personId: string, input: RecordMessagingConsentInput): Promise<{ eventId: string }> {
    if (input.status === 'withdrawn' && !input.reason) {
      throw new MessagingError('reason_required', 'A withdrawal of messaging consent needs a reason');
    }
    return withTx(ctx, async (tx) => {
      await this.requirePerson(tx, countryId, personId);
      const contact: ContactRef = 'phoneNumberId' in input.contact ? { phoneNumberId: input.contact.phoneNumberId } : { email: input.contact.email };
      const own = await sql`
        select 1 from person_contacts where person_id = ${personId}::uuid and ${
          'phoneNumberId' in contact ? sql`phone_number_id = ${contact.phoneNumberId}::uuid` : sql`lower(email::text) = ${contact.email.toLowerCase()}`
        } limit 1`.execute(tx);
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
