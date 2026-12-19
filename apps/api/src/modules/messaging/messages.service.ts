import { Injectable } from '@nestjs/common';
import { sql, type Kysely, type RawBuilder } from 'kysely';
import type { MessagePurpose, Page, PageQuery } from '@bms/shared';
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
}

export interface TemplateRow {
  contentSid: string;
  name: string;
  language: string;
  variables: string[];
  whatsappState: string;
  /** What this country sends with it (purpose and language), from its mappings. */
  usedFor: Array<{ purpose: string; language: string }>;
}

interface Raw {
  id: string; e164: string | null; purpose: MessagePurpose | null; channel: MessageRow['channel']; status: string; suppress_reason: string | null;
  hold_reason: string | null; not_before: Date | null; outcome_unknown: boolean; cost_micros: string | null; est_cost_micros: string | null;
  language: 'ar' | 'en' | null; invitation: boolean; ref_code: string | null; fallback_of: string | null; household_id: string | null; person_id: string | null;
  created_at: Date; sent_at: Date | null; created_key: string; last_error?: string | null;
}

const iso = (d: Date | null): string | null => (d ? d.toISOString() : null);
const num = (v: string | null): number | null => (v === null ? null : Number(v));

function toRow(r: Raw): MessageRow {
  const final = (FINAL_STATUSES as readonly string[]).includes(r.status);
  const benign = r.suppress_reason !== null && BENIGN_SUPPRESSIONS.includes(r.suppress_reason);
  // What the actions of Task 8 accept: a final WhatsApp or SMS message to a family (or an invitation), that is not a harmless skip.
  const canResend = final && !benign && r.channel !== 'email' && r.purpose !== null && (r.invitation || (r.household_id !== null && r.person_id !== null));
  return {
    id: r.id, maskedPhone: maskPhone(r.e164), purpose: r.purpose, channel: r.channel, status: r.status, suppressReason: r.suppress_reason,
    holdReason: r.hold_reason, notBefore: iso(r.not_before), outcomeUnknown: r.outcome_unknown, costMicros: num(r.cost_micros), estCostMicros: num(r.est_cost_micros),
    language: r.language, invitation: r.invitation, householdRef: r.ref_code, fallbackOf: r.fallback_of, createdAt: r.created_at.toISOString(), sentAt: iso(r.sent_at),
    final, canResend, canSendOtherChannel: canResend && !r.invitation,
  };
}

const COLUMNS = sql`o.id, pn.e164, o.purpose, o.channel, o.status, o.suppress_reason, o.hold_reason, o.not_before, o.outcome_unknown,
  o.cost_micros::text as cost_micros, o.est_cost_micros::text as est_cost_micros, o.language, (o.invitation_id is not null) as invitation,
  h.ref_code, o.fallback_of, o.household_id, o.person_id, o.created_at, o.sent_at,
  to_char(o.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as created_key`;
const FROM = sql`from outbox_messages o
  left join phone_numbers pn on pn.id = o.phone_number_id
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
    return withTx(ctx, async (tx: Kysely<DB>) => {
      const own = (await sql<{ id: string; channel: 'whatsapp' | 'sms'; from_e164: string; body: string | null; received_at: Date; country_id: string | null }>`
        select id::text, channel, from_e164, body, received_at, country_id from inbound_messages
        where country_id = ${countryId}::uuid and (${before}::bigint is null or id < ${before}::bigint) order by id desc limit ${q.limit + 1}`.execute(tx)).rows;
      const unknown = admin
        ? (await sql<{ id: string; channel: 'whatsapp' | 'sms'; from_e164: string; body: string | null; received_at: Date }>`
            select id::text, channel, from_e164, body, received_at from app.unknown_inbound_messages(${before}::bigint, ${q.limit + 1})`.execute(tx)).rows.map((r) => ({ ...r, country_id: null }))
        : [];
      const merged = [...own, ...unknown].sort((a, b) => Number(BigInt(b.id) - BigInt(a.id)) || 0).slice(0, q.limit + 1);
      const items: ReplyRow[] = merged.slice(0, q.limit).map((r) => ({
        id: r.id, maskedPhone: maskPhone(r.from_e164), channel: r.channel, body: r.body, receivedAt: r.received_at.toISOString(), unknownNumber: r.country_id === null,
      }));
      return { items, nextCursor: merged.length > q.limit && items.length ? Buffer.from(items[items.length - 1]!.id).toString('base64url') : null };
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
