import { randomUUID } from 'node:crypto';
import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { sql, type Kysely } from 'kysely';
import { CountryReachSettingsSchema, type Channel, type ConsentPurpose, type ConsentSource, type ConsentStatus, type HouseholdReplyInput, type MessagePurpose } from '@bms/shared';
import type { FamilyEmailQueued, SendFamilyEmailInput } from '@bms/shared/src/messaging/family-email-texts';
import type { DB } from '../../platform/db';
import { invalidCursor } from '../../platform/pagination';
import { withTx, type RequestCtx } from '../../platform/tx';
import { DistributionError } from '../distributions/distributions.errors';
import { TokensService } from '../distributions/tokens.service';
import { maskPhone } from '../messaging/mask-phone';
import { OutboxService, type QueueResult } from '../messaging/outbox.service';

/** What one holder's digital ID came to: the ID, and what happened to the phone message and the email (null: no email address in force). */
export interface DigitalSend { personId: string; digitalIdId: string; message: QueueResult; email: QueueResult | null }

export interface ApprovalDigitalId {
  /** The country has "digital ID on approval" off: nothing was issued or sent. */
  off: boolean;
  /** The household has no living head to hold the digital ID: nothing was issued. Staff choose a holder on the profile. */
  needsHolder: boolean;
  issued: DigitalSend[];
}

export interface ProfileContact { kind: 'phone' | 'email'; key: string; masked: string }
export interface ProfileConsent { personId: string; contactKey: string; channel: Channel; purpose: ConsentPurpose; status: ConsentStatus; source: ConsentSource; recordedAt: string }
export interface ProfileMessage {
  id: string; personId: string | null; purpose: MessagePurpose | null; channel: Channel; status: string; suppressReason: string | null;
  digitalIdId: string | null; createdAt: string; sentAt: string | null;
}
/**
 * One row of the household thread: a message sent to the family (`out`, never with its text) or a reply from the family (`in`, with its text).
 * `id` is `o:<outbox id>` or `i:<inbound id>`; `at` is when it was queued or received.
 */
export interface ThreadItem {
  id: string; direction: 'out' | 'in'; at: string; personId: string | null; channel: Channel;
  purpose: MessagePurpose | null; status: string | null; suppressReason: string | null; digitalIdId: string | null; sentAt: string | null; body: string | null;
  /** A staff free-text reply (no purpose): the page labels it "Reply from staff". Its text is not shown either. */
  freeText: boolean;
  /** The name of an email staff sent by hand (no purpose); null on every other row. */
  emailTemplate: string | null;
  /** A reply's attachments (Task 8): a kept one opens through GET /api/inbound-media/:id/url; a refused one only says so. */
  media?: ThreadMedia[];
}
export type ThreadMedia = { id: string; contentType: string } | { refused: 'type' | 'size'; contentType: string };
export interface ThreadPage { items: ThreadItem[]; nextCursor: string | null }
const THREAD_PAGE = 50;

/** The thread cursor: base64url JSON { at, id } of the last row shown (at with microseconds, so no row is skipped or repeated). */
const encodeThreadCursor = (at: string, id: string): string => Buffer.from(JSON.stringify({ at, id })).toString('base64url');
function decodeThreadCursor(cursor: string | undefined): { at: string; id: string } | null {
  if (cursor === undefined) return null;
  if (cursor.length > 512) throw invalidCursor();
  let o: { at?: unknown; id?: unknown } | null = null;
  try { o = JSON.parse(Buffer.from(cursor, 'base64url').toString()) as typeof o; } catch { throw invalidCursor(); }
  if (!o || typeof o.at !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$/.test(o.at) || typeof o.id !== 'string' || !/^(o:[0-9a-f-]{36}|i:\d{19})$/.test(o.id)) throw invalidCursor();
  return { at: o.at, id: o.id };
}

export interface ProfileDigitalId {
  id: string; holderPersonId: string | null; holderRole: string | null; issuedAt: string; revokedAt: string | null; revokeReason: string | null;
  /** The newest approval/resend message that carried this ID's link. */
  lastMessage: { status: string; suppressReason: string | null; channel: Channel; createdAt: string } | null;
}
export interface HouseholdReach {
  /** The language messages to this family are in. */
  language: 'ar' | 'en';
  familyEmailAllowed: boolean;
  spouseCards: boolean;
  digitalIdOnApproval: boolean;
  persons: Array<{ id: string; nameAr: string | null; nameEn: string | null; role: string; deceased: boolean; contacts: ProfileContact[] }>;
  consent: ProfileConsent[];
  digitalIds: ProfileDigitalId[];
  /** The first page of the thread; `GET /api/households/:id/thread` gives the next ones. */
  thread: ThreadPage;
  /** Quiet hours in the country right now: a staff reply still goes at once, and the page warns above Send. */
  quietHoursNow: boolean;
}

const maskEmail = (e: string): string => {
  const [local = '', domain = ''] = e.split('@');
  return `${local.slice(0, 1)}•••@${domain}`;
};

/**
 * Digital IDs from the staff side (design 5.6, 12.1): issued with the approval, sent again, replaced, revoked, and read for the profile.
 * A message never carries a link: it names the token (`digital:<id>`) and the worker unseals it when it sends (ruling R13).
 */
@Injectable()
export class DigitalIdService {
  constructor(
    @Inject(TokensService) private readonly tokens: TokensService,
    @Inject(OutboxService) private readonly outbox: OutboxService,
  ) {}

  /** The household must be in the request's country (the country is checked here, not only by RLS). */
  private async requireHousehold(tx: Kysely<DB>, countryId: string, householdId: string): Promise<{ ref: string }> {
    const h = (await sql<{ ref: string | null }>`select ref_code as ref from households where id = ${householdId}::uuid and country_id = ${countryId}::uuid`.execute(tx)).rows[0];
    if (!h) throw new NotFoundException({ error: 'household_not_found', message: 'This household is not in this country. Check the link or search for the household again.' });
    return { ref: h.ref ?? householdId };
  }

  /** The head who holds the default card, and (when the country allows spouse cards) each living spouse, in the order the card holders are chosen. */
  private async holders(tx: Kysely<DB>, countryId: string, householdId: string, spouseCards: boolean): Promise<Array<{ personId: string; role: 'head' | 'spouse' }>> {
    const head = await this.livingHead(tx, countryId, householdId);
    if (!head) return [];
    const out: Array<{ personId: string; role: 'head' | 'spouse' }> = [{ personId: head, role: 'head' }];
    if (spouseCards) {
      const spouses = (await sql<{ id: string }>`select id from persons where household_id = ${householdId}::uuid and country_id = ${countryId}::uuid
        and role_in_household = 'spouse' and not deceased order by created_at, id`.execute(tx)).rows;
      for (const s of spouses) out.push({ personId: s.id, role: 'spouse' });
    }
    return out;
  }

  /** The household's living head: the default card holder, and who gets the waiting list / not approved messages. */
  async livingHead(tx: Kysely<DB>, countryId: string, householdId: string): Promise<string | null> {
    const head = (await sql<{ id: string }>`select id from persons where household_id = ${householdId}::uuid and country_id = ${countryId}::uuid
      and role_in_household = 'head' and not deceased order by id::text limit 1`.execute(tx)).rows[0];
    return head?.id ?? null;
  }

  /** Queues the approval message of one digital ID for its holder: the phone message, and the family email where the country allows it. */
  private async send(tx: Kysely<DB>, householdId: string, personId: string, digitalIdId: string, key: string): Promise<DigitalSend> {
    const m = { purpose: 'approval_digital_id' as const, householdId, personId, trigger: digitalIdId, linkRef: `digital:${digitalIdId}` };
    const message = await this.outbox.queueHouseholdMessage(tx, { ...m, idempotencyKey: key });
    const email = await this.outbox.queueHouseholdEmail(tx, { ...m, idempotencyKey: `${key}:email` });
    return { personId, digitalIdId, message, email };
  }

  /**
   * Inside the approval's transaction (the household is already active): one digital ID per holder, and one `approval_digital_id` message per
   * holder, each to that holder's own contact point and consent. A holder without consent still gets the ID; the message row says why it was not sent.
   * No living head: nothing is issued and `needsHolder` says so, so the approval is not blocked by it.
   */
  async issueOnApproval(tx: Kysely<DB>, countryId: string, householdId: string): Promise<ApprovalDigitalId> {
    const c = (await sql<{ settings: unknown }>`select settings from countries where id = ${countryId}::uuid`.execute(tx)).rows[0];
    const settings = CountryReachSettingsSchema.parse(c?.settings ?? {});
    if (!settings.digitalIdOnApproval) return { off: true, needsHolder: false, issued: [] };
    const holders = await this.holders(tx, countryId, householdId, settings.spouseCards);
    if (holders.length === 0) return { off: false, needsHolder: true, issued: [] };
    const issued: DigitalSend[] = [];
    for (const h of holders) {
      const id = await this.tokens.issueDigital(tx, householdId, h.personId);
      issued.push(await this.send(tx, householdId, h.personId, id.id, `approval:${id.id}`));
    }
    return { off: false, needsHolder: false, issued };
  }

  /** An approval taken back (undo): the digital IDs it issued stop working. A message still waiting is refused by the worker (revoked link). */
  async revokeOnUndo(tx: Kysely<DB>, householdId: string): Promise<number> {
    return this.tokens.revokeDigital(tx, householdId, undefined, 'approval_undone');
  }

  /**
   * "Send again": the live digital ID of one holder (or of every holder) goes out once more, on the same link. The reveal checks that the ID
   * belongs to this household and country and leaves the audit record; the link itself is composed by the worker.
   */
  resend(ctx: RequestCtx, countryId: string, householdId: string, holderPersonId?: string): Promise<{ sent: DigitalSend[] }> {
    return withTx(ctx, async (tx) => {
      const h = await this.requireHousehold(tx, countryId, householdId);
      const live = (await sql<{ id: string; holder_person_id: string | null }>`
        select id, holder_person_id from digital_ids where household_id = ${householdId}::uuid and country_id = ${countryId}::uuid and kind = 'digital' and revoked_at is null
          ${holderPersonId ? sql`and holder_person_id = ${holderPersonId}::uuid` : sql``}
        order by issued_at, id`.execute(tx)).rows;
      if (live.length === 0) throw new DistributionError('no_digital_id', `The household ${h.ref} has no live digital ID. Issue a new digital ID first.`, { householdRef: h.ref });
      const sent: DigitalSend[] = [];
      for (const d of live) {
        await this.tokens.revealDigital(tx, d.id, { householdId, countryIds: [countryId] });
        if (!d.holder_person_id) continue;
        sent.push(await this.send(tx, householdId, d.holder_person_id, d.id, `manual:digital:${d.id}:${randomUUID()}`));
      }
      return { sent };
    });
  }

  /** Revokes the live digital ID of one holder (every holder when none is named). The printed card is not touched. */
  revoke(ctx: RequestCtx, countryId: string, householdId: string, holderPersonId: string | undefined, reason: string): Promise<{ revoked: number }> {
    return withTx(ctx, async (tx) => {
      const h = await this.requireHousehold(tx, countryId, householdId);
      const revoked = await this.tokens.revokeDigital(tx, householdId, holderPersonId, reason);
      if (revoked === 0) throw new DistributionError('no_digital_id', `The household ${h.ref} has no live digital ID. Issue a new digital ID first.`, { householdRef: h.ref });
      return { revoked };
    });
  }

  /**
   * Replaces the digital ID of one holder: the old one stops working, a new one is issued and sent. Without a named holder it is the head's;
   * a household with no living head must name the holder (`holder_needed`).
   */
  reissue(ctx: RequestCtx, countryId: string, householdId: string, holderPersonId?: string): Promise<{ sent: DigitalSend }> {
    return withTx(ctx, async (tx) => {
      const h = await this.requireHousehold(tx, countryId, householdId);
      let holder = holderPersonId;
      if (!holder) {
        holder = (await this.holders(tx, countryId, householdId, false))[0]?.personId;
        if (!holder) {
          throw new DistributionError('holder_needed', `The head of household of ${h.ref} is deceased or missing, so no digital ID can be issued automatically. Choose the living spouse or another head of household as the holder, then issue the digital ID.`, { householdRef: h.ref });
        }
      }
      const id = await this.tokens.issueDigital(tx, householdId, holder);
      return { sent: await this.send(tx, householdId, holder, id.id, `manual:digital:${id.id}`) };
    });
  }

  /** Everything the profile blocks show: who can be reached and how, what each person agreed to, the digital IDs, and the message history. */
  profile(ctx: RequestCtx, countryId: string, householdId: string): Promise<HouseholdReach> {
    return withTx(ctx, async (tx) => {
      await this.requireHousehold(tx, countryId, householdId);
      const c = (await sql<{ settings: unknown; time_zone: string }>`select settings, time_zone from countries where id = ${countryId}::uuid`.execute(tx)).rows[0];
      const settings = CountryReachSettingsSchema.parse(c?.settings ?? {});

      const people = (await sql<{ id: string; name_ar: string | null; name_en: string | null; role: string; deceased: boolean; email: string | null }>`
        select p.id, p.name_ar, p.name_en, p.role_in_household as role, p.deceased, nullif(lower(trim(p.details ->> 'email')), '') as email from persons p
        where p.household_id = ${householdId}::uuid and p.country_id = ${countryId}::uuid
          and (p.role_in_household in ('head', 'spouse') or nullif(trim(p.details ->> 'email'), '') is not null
               or exists (select 1 from messaging_consents m where m.person_id = p.id)
               or exists (select 1 from person_contacts pc where pc.person_id = p.id))
        order by case p.role_in_household when 'head' then 0 when 'spouse' then 1 else 2 end, p.created_at, p.id`.execute(tx)).rows;
      const ids = people.map((p) => p.id);
      const none = ids.length === 0;

      const phones = none ? [] : (await sql<{ person_id: string; phone_number_id: string; e164: string }>`
        select pc.person_id, pc.phone_number_id, pn.e164 from person_contacts pc join phone_numbers pn on pn.id = pc.phone_number_id
        where pc.person_id = any (${sql.val(ids)}::uuid[]) order by pc.created_at, pc.id`.execute(tx)).rows;
      const consent = none ? [] : (await sql<{ person_id: string; contact_key: string; channel: Channel; purpose: ConsentPurpose; status: ConsentStatus; source: ConsentSource; recorded_at: Date }>`
        select v.person_id, v.contact_key, v.channel, v.purpose, v.status, c.source, c.recorded_at
        from current_messaging_consent v join messaging_consents c on c.id = v.event_id
        where v.person_id = any (${sql.val(ids)}::uuid[]) order by v.person_id, v.contact_key, v.channel, v.purpose`.execute(tx)).rows;

      const phoneByKey = new Map(phones.map((p) => [`${p.person_id}:p:${p.phone_number_id}`, p.e164]));
      const contactsOf = (personId: string): ProfileContact[] => {
        const out = new Map<string, ProfileContact>();
        for (const p of phones) if (p.person_id === personId) out.set(`p:${p.phone_number_id}`, { kind: 'phone', key: `p:${p.phone_number_id}`, masked: maskPhone(p.e164) ?? '' });
        for (const k of consent) {
          if (k.person_id !== personId || out.has(k.contact_key)) continue;
          if (k.contact_key.startsWith('e:')) out.set(k.contact_key, { kind: 'email', key: k.contact_key, masked: maskEmail(k.contact_key.slice(2)) });
          else out.set(k.contact_key, { kind: 'phone', key: k.contact_key, masked: maskPhone(phoneByKey.get(`${personId}:${k.contact_key}`)) ?? '' });
        }
        // given on the application: the approval email may go there with nothing agreed yet, so staff must see it to stop it
        const given = people.find((p) => p.id === personId)?.email;
        if (given && !out.has(`e:${given}`)) out.set(`e:${given}`, { kind: 'email', key: `e:${given}`, masked: maskEmail(given) });
        return [...out.values()];
      };

      const digitalIds = (await sql<{
        id: string; holder_person_id: string | null; holder_role: string | null; issued_at: Date; revoked_at: Date | null; revoke_reason: string | null;
        m_status: string | null; m_suppress: string | null; m_channel: Channel | null; m_at: Date | null;
      }>`
        select d.id, d.holder_person_id, d.holder_role, d.issued_at, d.revoked_at, d.revoke_reason,
               m.status as m_status, m.suppress_reason as m_suppress, m.channel as m_channel, m.created_at as m_at
        from digital_ids d
        left join lateral (select o.status, o.suppress_reason, o.channel, o.created_at from outbox_messages o
                           where o.country_id = d.country_id and o.household_id = d.household_id and o.vars ->> 'linkRef' = 'digital:' || d.id::text
                           order by o.created_at desc, o.id desc limit 1) m on true
        where d.household_id = ${householdId}::uuid and d.country_id = ${countryId}::uuid and d.kind = 'digital'
        order by d.revoked_at is not null, d.issued_at desc, d.id limit 20`.execute(tx)).rows;

      const thread = await this.threadPage(tx, countryId, householdId, null);

      const language = (await sql<{ l: 'ar' | 'en' }>`select preferred_language as l from households where id = ${householdId}::uuid`.execute(tx)).rows[0]!.l;
      return {
        language,
        familyEmailAllowed: settings.familyEmailAllowed,
        spouseCards: settings.spouseCards,
        digitalIdOnApproval: settings.digitalIdOnApproval,
        persons: people.map((p) => ({ id: p.id, nameAr: p.name_ar, nameEn: p.name_en, role: p.role, deceased: p.deceased, contacts: contactsOf(p.id) })),
        consent: consent.map((k) => ({ personId: k.person_id, contactKey: k.contact_key, channel: k.channel, purpose: k.purpose, status: k.status, source: k.source, recordedAt: k.recorded_at.toISOString() })),
        digitalIds: digitalIds.map((d) => ({
          id: d.id, holderPersonId: d.holder_person_id, holderRole: d.holder_role, issuedAt: d.issued_at.toISOString(), revokedAt: d.revoked_at ? d.revoked_at.toISOString() : null, revokeReason: d.revoke_reason,
          lastMessage: d.m_status && d.m_channel && d.m_at ? { status: d.m_status, suppressReason: d.m_suppress, channel: d.m_channel, createdAt: d.m_at.toISOString() } : null,
        })),
        thread,
        quietHoursNow: c ? this.outbox.quietNow(c.time_zone, c.settings) : false,
      };
    });
  }

  /** Staff answer one of the family's replies in free text (Task 7): see OutboxService.queueReply. */
  reply(ctx: RequestCtx, countryId: string, householdId: string, input: HouseholdReplyInput): Promise<{ outboxId: string; quietHoursWarning: boolean; segments: number }> {
    return withTx(ctx, async (tx) => {
      await this.requireHousehold(tx, countryId, householdId);
      return this.outbox.queueReply(tx, { countryId, householdId, inboundId: String(BigInt(input.inboundId.replace(/^i:/, ''))), body: input.body });
    });
  }

  /** Staff send this family one of the emails a System Admin made: see OutboxService.queueTemplateEmail. */
  sendEmail(ctx: RequestCtx, countryId: string, householdId: string, input: SendFamilyEmailInput): Promise<FamilyEmailQueued> {
    return withTx(ctx, async (tx) => {
      await this.requireHousehold(tx, countryId, householdId);
      return this.outbox.queueTemplateEmail(tx, { countryId, householdId, ...input });
    });
  }

  /** The household thread after `cursor`: messages sent and replies received, newest first. */
  thread(ctx: RequestCtx, countryId: string, householdId: string, cursor: string | undefined): Promise<ThreadPage> {
    const after = decodeThreadCursor(cursor);
    return withTx(ctx, async (tx) => {
      await this.requireHousehold(tx, countryId, householdId);
      return this.threadPage(tx, countryId, householdId, after);
    });
  }

  private async threadPage(tx: Kysely<DB>, countryId: string, householdId: string, after: { at: string; id: string } | null): Promise<ThreadPage> {
    // Inbound ids are zero-padded so the (at, id) order of the text key is the order of the number.
    const rows = (await sql<{
      key: string; dir: 'out' | 'in'; at: string; person_id: string | null; channel: Channel; purpose: MessagePurpose | null; status: string | null;
      suppress_reason: string | null; link_ref: string | null; sent_at: Date | null; body: string | null; free_text: boolean; email_template: string | null;
      media: Array<{ id: string; contentType: string; refused: 'type' | 'size' | null }> | null;
    }>`
      select t.key, t.dir, to_char(t.at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as at, t.person_id, t.channel, t.purpose, t.status,
             t.suppress_reason, t.link_ref, t.sent_at, t.body, t.free_text, t.email_template,
             (select json_agg(json_build_object('id', x.id::text, 'contentType', x.content_type, 'refused', x.refused) order by x.n)
              from inbound_media x where x.inbound_id = t.inbound_id) as media
      from (
        -- a staff reply that failed at send time shows why (its window closed) in place of a suppress reason
        select 'o:' || o.id::text as key, 'out' as dir, o.created_at as at, o.person_id, o.channel, o.purpose, o.status,
               case when o.template = 'free_text' and o.status = 'failed' then o.last_error else o.suppress_reason end as suppress_reason,
               o.vars ->> 'linkRef' as link_ref, o.sent_at, null::text as body, o.template = 'free_text' as free_text, e.name as email_template, null::bigint as inbound_id
        from outbox_messages o left join email_templates e on e.id = o.email_template_id
        where o.household_id = ${householdId}::uuid and o.country_id = ${countryId}::uuid and o.recipient_kind = 'household'
        union all
        select 'i:' || lpad(m.id::text, 19, '0'), 'in', m.received_at, m.person_id, m.channel, null, null, null, null, null, m.body, false, null, m.id
        from inbound_messages m
        where m.household_id = ${householdId}::uuid and m.country_id = ${countryId}::uuid
      ) t
      where ${after === null}::boolean or (t.at, t.key) < (${after?.at ?? null}::timestamptz, ${after?.id ?? null}::text)
      order by t.at desc, t.key desc
      limit ${THREAD_PAGE + 1}`.execute(tx)).rows;
    const page = rows.slice(0, THREAD_PAGE);
    const last = page[page.length - 1];
    return {
      items: page.map((r) => ({
        id: r.key, direction: r.dir, at: r.at, personId: r.person_id, channel: r.channel, purpose: r.purpose, status: r.status, suppressReason: r.suppress_reason,
        digitalIdId: r.link_ref?.startsWith('digital:') ? r.link_ref.slice(8) : null, sentAt: r.sent_at ? r.sent_at.toISOString() : null, body: r.body, freeText: r.free_text, emailTemplate: r.email_template,
        ...(r.media ? { media: r.media.map((x): ThreadMedia => (x.refused ? { refused: x.refused, contentType: x.contentType } : { id: x.id, contentType: x.contentType })) } : {}),
      })),
      nextCursor: rows.length > THREAD_PAGE && last ? encodeThreadCursor(last.at, last.key) : null,
    };
  }
}
