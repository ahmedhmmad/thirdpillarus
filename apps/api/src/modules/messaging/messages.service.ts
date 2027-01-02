import { Injectable } from '@nestjs/common';
import { sql, type Kysely, type RawBuilder } from 'kysely';
import { CountryReachSettingsSchema, type MessagePurpose, type Page, type PageQuery } from '@bms/shared';
import type { DB } from '../../platform/db';
import { decodeKeyCursor, invalidCursor, toKeyPage } from '../../platform/pagination';
import { withTx, type RequestCtx } from '../../platform/tx';
import { FINAL_STATUSES } from './message-actions.service';
import { maskPhone } from './mask-phone';
import { MessagingError } from './messaging.errors';

/** The Messages page tabs. Sent: on its way or arrived. Queued: not handed to Twilio yet. Attention: someone should look at it. */
export const MESSAGE_TABS = ['sent', 'queued', 'attention'] as const;
export type MessageTab = (typeof MESSAGE_TABS)[number];
export const MESSAGE_STATUSES = ['queued', 'processing', 'accepted', 'sent', 'delivered', 'read', 'failed', 'undelivered', 'suppressed', 'awaiting_investigation'] as const;
export const TAB_STATUSES: Record<MessageTab, readonly string[]> = {
  sent: ['accepted', 'sent', 'delivered', 'read'],
  queued: ['queued', 'processing'],
  attention: ['failed', 'undelivered', 'suppressed', 'awaiting_investigation'],
};

/** A suppression that is the system working as meant (the same message went out lately, the link was closed): nothing to resend. */
const BENIGN_SUPPRESSIONS = ['duplicate_recent', 'invitation_closed'];

export interface MessageFilter {
  tab?: MessageTab;
  status?: (typeof MESSAGE_STATUSES)[number];
  purpose?: MessagePurpose;
  channel?: 'whatsapp' | 'sms' | 'email';
  from?: string;
  to?: string;
}

export interface MessageRow {
  id: string;
  /** `+970 59 ••• 4412`, or null when nobody was reachable (suppressed before an address was chosen). */
  maskedPhone: string | null;
  purpose: MessagePurpose | null;
  /** The name of an email staff sent by hand from a family's page (no purpose); null on every other row. */
  emailTemplate: string | null;
  channel: 'whatsapp' | 'sms' | 'email';
  status: string;
  suppressReason: string | null;
  holdReason: string | null;
  notBefore: string | null;
  /** Twilio could not confirm whether it went out: check before sending again. */
  outcomeUnknown: boolean;
  /** Micro-dollars (1 = $0.000001): what Twilio charged, or null before it is known. */
  costMicros: number | null;
  estCostMicros: number | null;
  language: 'ar' | 'en' | null;
  invitation: boolean;
  householdRef: string | null;
  fallbackOf: string | null;
  createdAt: string;
  sentAt: string | null;
  /** Nothing more will happen to it by itself. */
  final: boolean;
  canResend: boolean;
  canSendOtherChannel: boolean;
}

export type TimelineKind = 'queued' | 'handed_over' | 'status' | 'confirmed' | 'suppressed' | 'fallback';
export interface TimelineEvent { at: string; kind: TimelineKind; status?: string; reason?: string; channel?: string; messageId?: string }
export interface MessageDetail extends MessageRow { lastError: string | null; timeline: TimelineEvent[] }

export interface ReplyRow {
  id: string;
  maskedPhone: string | null;
  channel: 'whatsapp' | 'sms';
  /** The family's words, up to 1000 characters. Replies are what staff need to read; outbound bodies are never returned. */
  body: string | null;
  receivedAt: string;
  /** The number matches no family: only System Admins see these. */
  unknownNumber: boolean;
  /** Not linked to a household (a number shared by households, or an unknown number): staff may assign it (Task 9). */
  assignable: boolean;
  /** The earlier replies from the same number that are still not linked, newest first (for an unknown number: those on this page). */
  earlierIds: string[];
}

export interface AssignInput { householdId: string; personId?: string | null; alsoInboundIds?: string[] }

export interface TemplateRow {
  contentSid: string;
  name: string;
  language: string;
  variables: string[];
  whatsappState: string;
  /** What this country sends with it (purpose and language), from its mappings. */
  usedFor: Array<{ purpose: string; language: string }>;
}

/** The top of the Messages page: this month's figures (the country's own month), its quiet hours, and what it can send with. */
export interface MessagesSummary {
  /** Handed to WhatsApp or SMS this month, whatever happened after. */
  sent: number;
  delivered: number;
  failed: number;
  whatsapp: number;
  sms: number;
  /** Micro-dollars charged so far for those messages (a price Twilio has not given yet counts as nothing). */
  costMicros: number;
  sentByPurpose: Partial<Record<MessagePurpose, number>>;
  quietStart: string;
  quietEnd: string;
  /** Sending is held, for this country or for every country. */
  paused: boolean;
  /** The country is locked: messages to families wait until it is unlocked. */
  countryLocked: boolean;
  providers: Record<'whatsapp' | 'sms', ProviderState>;
}
/** connected: a sender is chosen and Twilio still has it; unavailable: Twilio no longer has it; not_set: no sender chosen for the country. */
export type ProviderState = 'connected' | 'unavailable' | 'not_set';

interface Raw {
  id: string; e164: string | null; purpose: MessagePurpose | null; channel: MessageRow['channel']; status: string; suppress_reason: string | null;
  hold_reason: string | null; not_before: Date | null; outcome_unknown: boolean; cost_micros: string | null; est_cost_micros: string | null;
  language: 'ar' | 'en' | null; invitation: boolean; ref_code: string | null; fallback_of: string | null; household_id: string | null; person_id: string | null;
  created_at: Date; sent_at: Date | null; created_key: string; last_error?: string | null; email_template: string | null;
}

const iso = (d: Date | null): string | null => (d ? d.toISOString() : null);
const num = (v: string | null): number | null => (v === null ? null : Number(v));

function toRow(r: Raw): MessageRow {
  const final = (FINAL_STATUSES as readonly string[]).includes(r.status);
  const benign = r.suppress_reason !== null && BENIGN_SUPPRESSIONS.includes(r.suppress_reason);
  // What the actions of Task 8 accept: a final WhatsApp or SMS message to a family (or an invitation), that is not a harmless skip.
  const canResend = final && !benign && r.channel !== 'email' && r.purpose !== null && (r.invitation || (r.household_id !== null && r.person_id !== null));
  return {
    id: r.id, maskedPhone: maskPhone(r.e164), purpose: r.purpose, emailTemplate: r.email_template, channel: r.channel, status: r.status, suppressReason: r.suppress_reason,
    holdReason: r.hold_reason, notBefore: iso(r.not_before), outcomeUnknown: r.outcome_unknown, costMicros: num(r.cost_micros), estCostMicros: num(r.est_cost_micros),
    language: r.language, invitation: r.invitation, householdRef: r.ref_code, fallbackOf: r.fallback_of, createdAt: r.created_at.toISOString(), sentAt: iso(r.sent_at),
    final, canResend, canSendOtherChannel: canResend && !r.invitation,
  };
}

const COLUMNS = sql`o.id, pn.e164, o.purpose, o.channel, o.status, o.suppress_reason, o.hold_reason, o.not_before, o.outcome_unknown,
  o.cost_micros::text as cost_micros, o.est_cost_micros::text as est_cost_micros, o.language, (o.invitation_id is not null) as invitation,
  h.ref_code, o.fallback_of, o.household_id, o.person_id, o.created_at, o.sent_at, et.name as email_template,
  to_char(o.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as created_key`;
const FROM = sql`from outbox_messages o
  left join phone_numbers pn on pn.id = o.phone_number_id
  left join email_templates et on et.id = o.email_template_id
  left join households h on h.id = o.household_id and h.country_id = o.country_id`;

/**
 * What the Messages page reads. Only messages to families are listed (recipient_kind household): staff email, including the admin test
 * message, is not a family message and never appears here. No row carries a body, `vars`, or a full phone number.
 */
@Injectable()
export class MessagesService {
  list(ctx: RequestCtx, countryId: string, f: MessageFilter, q: PageQuery): Promise<Page<MessageRow>> {
    let statuses: readonly string[] = f.tab ? TAB_STATUSES[f.tab] : MESSAGE_STATUSES;
    if (f.status) statuses = statuses.filter((s) => s === f.status);
    if (statuses.length === 0) return Promise.resolve({ items: [], nextCursor: null });
    const after = decodeKeyCursor(q.cursor, 1);
    const conds: RawBuilder<unknown>[] = [
      sql`o.recipient_kind = 'household'`,
      sql`o.country_id = ${countryId}::uuid`,
      sql`o.status = any (${sql.val([...statuses])}::text[])`,
    ];
    if (f.purpose) conds.push(sql`o.purpose = ${f.purpose}`);
    if (f.channel) conds.push(sql`o.channel = ${f.channel}`);
    if (f.from) conds.push(sql`o.created_at >= ${f.from}::date`);
    if (f.to) conds.push(sql`o.created_at < (${f.to}::date + 1)`);
    if (after) conds.push(sql`(o.created_at, o.id) < (${after.values[0]}::timestamptz, ${after.id}::uuid)`);
    return withTx(ctx, async (tx) => {
      const rows = (await sql<Raw>`select ${COLUMNS} ${FROM} where ${sql.join(conds, sql` and `)}
        order by o.created_at desc, o.id desc limit ${q.limit + 1}`.execute(tx)).rows;
      const page = toKeyPage(rows, q, (r) => [r.created_key]);
      return { items: page.items.map(toRow), nextCursor: page.nextCursor };
    });
  }

  /** This month's figures for families' WhatsApp and SMS messages (staff email never counts), with the country's quiet hours and senders. */
  summary(ctx: RequestCtx, countryId: string): Promise<MessagesSummary> {
    return withTx(ctx, async (tx) => {
      const c = (await sql<{ time_zone: string; settings: unknown; locked: boolean }>`select time_zone, settings, locked_at is not null as locked from countries where id = ${countryId}::uuid`.execute(tx)).rows[0]!;
      const parsed = CountryReachSettingsSchema.safeParse(c.settings);
      const reach = parsed.success ? parsed.data : CountryReachSettingsSchema.parse({});
      const rows = (await sql<{ purpose: MessagePurpose | null; channel: 'whatsapp' | 'sms'; n: number; delivered: number; failed: number; cost: string }>`
        select purpose, channel, count(*) filter (where sent_at is not null)::int as n,
          count(*) filter (where status in ('delivered', 'read'))::int as delivered,
          count(*) filter (where status in ('failed', 'undelivered'))::int as failed,
          coalesce(sum(cost_micros), 0)::text as cost
        from outbox_messages
        where recipient_kind = 'household' and country_id = ${countryId}::uuid and channel in ('whatsapp', 'sms')
          -- a message the provider refused outright was never sent, but it did fail
          and (sent_at is not null or status = 'failed')
          and coalesce(sent_at, updated_at) >= date_trunc('month', now() at time zone ${c.time_zone}) at time zone ${c.time_zone}
        group by purpose, channel`.execute(tx)).rows;
      const total = (pick: (r: (typeof rows)[number]) => number) => rows.reduce((sum, r) => sum + pick(r), 0);
      const sentByPurpose: Partial<Record<MessagePurpose, number>> = {};
      for (const r of rows) if (r.purpose) sentByPurpose[r.purpose] = (sentByPurpose[r.purpose] ?? 0) + r.n;
      const p = (await sql<{ global_paused: boolean | null; wa: string | null; wa_state: string | null; sms: string | null; sms_state: string | null }>`
        select (select global_paused from messaging_config where id = 1) as global_paused,
          s.whatsapp_sender_sid as wa, w.state as wa_state, s.sms_sender_sid as sms, m.state as sms_state
        from (select 1) one
        left join messaging_country_senders s on s.country_id = ${countryId}::uuid
        left join twilio_senders w on w.sid = s.whatsapp_sender_sid
        left join twilio_senders m on m.sid = s.sms_sender_sid`.execute(tx)).rows[0]!;
      const provider = (sid: string | null, state: string | null): ProviderState => (!sid ? 'not_set' : state === 'available' ? 'connected' : 'unavailable');
      return {
        sent: total((r) => r.n), delivered: total((r) => r.delivered), failed: total((r) => r.failed),
        whatsapp: total((r) => (r.channel === 'whatsapp' ? r.n : 0)), sms: total((r) => (r.channel === 'sms' ? r.n : 0)),
        costMicros: total((r) => Number(r.cost)), sentByPurpose,
        quietStart: reach.quietStart, quietEnd: reach.quietEnd, paused: p.global_paused !== false || reach.messagingPaused, countryLocked: c.locked,
        providers: { whatsapp: provider(p.wa, p.wa_state), sms: provider(p.sms, p.sms_state) },
      };
    });
  }

  /** One message and its timeline: what the database recorded, oldest first. */
  detail(ctx: RequestCtx, countryId: string, id: string): Promise<MessageDetail> {
    return withTx(ctx, async (tx) => {
      const r = (await sql<Raw & { provider_id: string | null; reconciled_at: Date | null; updated_at: Date }>`
        select ${COLUMNS}, o.last_error, o.provider_id, o.reconciled_at, o.updated_at ${FROM}
        where o.id = ${id}::uuid and o.country_id = ${countryId}::uuid and o.recipient_kind = 'household'`.execute(tx)).rows[0];
      if (!r) throw new MessagingError('message_not_found', 'Message not found in the selected country');
      const row = toRow(r);
      const events: TimelineEvent[] = [{ at: row.createdAt, kind: 'queued' }];
      if (r.sent_at) events.push({ at: r.sent_at.toISOString(), kind: 'handed_over', channel: r.channel });
      if (r.provider_id) {
        const callbacks = (await sql<{ status: string; received_at: Date }>`select status, received_at from outbox_callbacks where sid = ${r.provider_id} order by received_at, status`.execute(tx)).rows;
        for (const c of callbacks) events.push({ at: c.received_at.toISOString(), kind: 'status', status: c.status });
      }
      if (r.reconciled_at) events.push({ at: r.reconciled_at.toISOString(), kind: 'confirmed' });
      if (r.status === 'suppressed') events.push({ at: r.updated_at.toISOString(), kind: 'suppressed', ...(r.suppress_reason ? { reason: r.suppress_reason } : {}) });
      const fallbacks = (await sql<{ id: string; channel: string; created_at: Date }>`
        select id, channel, created_at from outbox_messages where fallback_of = ${id}::uuid and country_id = ${countryId}::uuid order by created_at`.execute(tx)).rows;
      for (const f of fallbacks) events.push({ at: f.created_at.toISOString(), kind: 'fallback', channel: f.channel, messageId: f.id });
      events.sort((a, b) => a.at.localeCompare(b.at));
      return { ...row, lastError: r.last_error ?? null, timeline: events };
    });
  }

  /** The families' replies that are not STOP or START, newest first. Rows from unknown numbers (no country) only for a System Admin. */
  replies(ctx: RequestCtx, countryId: string, admin: boolean, q: PageQuery): Promise<Page<ReplyRow>> {
    const before = decodeIdCursor(q.cursor);
    type R = { id: string; channel: 'whatsapp' | 'sms'; from_e164: string; body: string | null; received_at: Date; country_id: string | null; linked: boolean; earlier: string[] | null };
    return withTx(ctx, async (tx: Kysely<DB>) => {
      const own = (await sql<R>`
        select m.id::text, m.channel, m.from_e164, m.body, m.received_at, m.country_id, (m.household_id is not null) as linked,
          case when m.household_id is null then array(select e.id::text from inbound_messages e
            where e.country_id = m.country_id and e.from_e164 = m.from_e164 and e.household_id is null and e.id < m.id order by e.id desc limit 50) end as earlier
        from inbound_messages m
        where m.country_id = ${countryId}::uuid and (${before}::bigint is null or m.id < ${before}::bigint) order by m.id desc limit ${q.limit + 1}`.execute(tx)).rows;
      const unknownRows = admin
        ? (await sql<{ id: string; channel: 'whatsapp' | 'sms'; from_e164: string; body: string | null; received_at: Date }>`
            select id::text, channel, from_e164, body, received_at from app.unknown_inbound_messages(${before}::bigint, ${q.limit + 1})`.execute(tx)).rows
        : [];
      // An unknown number's rows are never linked (assigning gives them a country); its earlier rows are those on this page.
      const unknown: R[] = unknownRows.map((r) => ({
        ...r, country_id: null, linked: false,
        earlier: unknownRows.filter((e) => e.from_e164 === r.from_e164 && BigInt(e.id) < BigInt(r.id)).map((e) => e.id),
      }));
      const merged = [...own, ...unknown].sort((a, b) => Number(BigInt(b.id) - BigInt(a.id)) || 0).slice(0, q.limit + 1);
      const items: ReplyRow[] = merged.slice(0, q.limit).map((r) => ({
        id: r.id, maskedPhone: maskPhone(r.from_e164), channel: r.channel, body: r.body, receivedAt: r.received_at.toISOString(), unknownNumber: r.country_id === null,
        assignable: !r.linked, earlierIds: r.earlier ?? [],
      }));
      return { items, nextCursor: merged.length > q.limit && items.length ? Buffer.from(items[items.length - 1]!.id).toString('base64url') : null };
    });
  }

  /**
   * Links a reply that is not linked (a shared or an unknown number), plus the earlier ones named in `alsoInboundIds`, to a household of the
   * country (plan call 8); sets the country on them and their media, opens the "New reply" item and audits `inbound_assigned`.
   * app.assign_inbound (0078) checks the caller and the rows itself: a row with no country is for a System Admin only.
   * Without a person, the household's living head is the person (as the webhook links a number of several members).
   */
  assign(ctx: RequestCtx, countryId: string, id: string, input: AssignInput): Promise<{ linked: number }> {
    return withTx(ctx, async (tx) => {
      const hh = (await sql<{ id: string }>`select id from households where id = ${input.householdId}::uuid and country_id = ${countryId}::uuid`.execute(tx)).rows[0];
      if (!hh) throw new MessagingError('household_country_mismatch', 'The household is not in the selected country. Choose a household of this country.');
      let personId = input.personId ?? null;
      if (personId) {
        const p = (await sql`select 1 from persons where id = ${personId}::uuid and household_id = ${hh.id}::uuid and country_id = ${countryId}::uuid`.execute(tx)).rows[0];
        if (!p) throw new MessagingError('person_not_in_household', 'The person is not a member of this household. Choose a member of the household.');
      } else {
        personId = (await sql<{ id: string }>`select id from persons where household_id = ${hh.id}::uuid and country_id = ${countryId}::uuid and not deceased
          order by (role_in_household = 'head') desc, created_at, id limit 1`.execute(tx)).rows[0]?.id ?? null;
        if (!personId) throw new MessagingError('person_not_in_household', 'The household has no living member to link the reply to.');
      }
      const ids = [id, ...(input.alsoInboundIds ?? []).filter((x) => x !== id)];
      const linked = (await sql<{ n: number }>`select app.assign_inbound(${ids}::bigint[], ${countryId}::uuid, ${hh.id}::uuid, ${personId}::uuid) as n`.execute(tx)).rows[0]!.n;
      if (linked === 0) throw new MessagingError('inbound_not_assignable', 'This reply was not found, is already linked to a household, or needs a System Admin (a number nobody knows).');
      await sql`select app.audit_business('inbound_assigned', null, ${JSON.stringify({ inboundId: id, householdId: hh.id, personId, countryId, linked })}::jsonb)`.execute(tx);
      return { linked };
    });
  }

  /** The synced Twilio templates (read-only; they are edited in Twilio), with what this country sends with each. */
  templates(ctx: RequestCtx, countryId: string): Promise<TemplateRow[]> {
    return withTx(ctx, async (tx) => {
      const rows = (await sql<{ content_sid: string; name: string; language: string; variables: string[]; whatsapp_state: string }>`
        select content_sid, name, language, variables, whatsapp_state from twilio_templates order by name, language`.execute(tx)).rows;
      const maps = (await sql<{ content_sid: string; purpose: string; language: string }>`
        select content_sid, purpose, language from messaging_mappings where country_id = ${countryId}::uuid order by purpose, language`.execute(tx)).rows;
      return rows.map((t) => ({
        contentSid: t.content_sid, name: t.name, language: t.language, variables: t.variables, whatsappState: t.whatsapp_state,
        usedFor: maps.filter((m) => m.content_sid === t.content_sid).map((m) => ({ purpose: m.purpose, language: m.language })),
      }));
    });
  }
}

function decodeIdCursor(cursor: string | undefined): string | null {
  if (cursor === undefined) return null;
  const id = Buffer.from(cursor, 'base64url').toString();
  if (!/^\d{1,18}$/.test(id)) throw invalidCursor();
  return id;
}
