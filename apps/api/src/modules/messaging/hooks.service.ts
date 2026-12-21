import { Inject, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { sql, type Kysely } from 'kysely';
import { validateTwilioSignature, type SecretStore } from '@bms/messaging';
import { DB_TOKEN, type DB } from '../../platform/db';
import { registerLogSecrets } from '../../platform/log';
import { NotifyService } from '../notify/notify.service';
import { ConsentService } from './consent.service';
import { SECRET_STORE } from './config.service';

/** The public address Twilio calls (`https://<app domain>`), the base of the URL its signature covers. */
export const MESSAGING_BASE_URL = Symbol('BMS_MESSAGING_BASE_URL');

/** After a new Auth Token is activated, a callback signed with the previous one is still accepted for this long (Twilio's in-flight callbacks). */
export const PREVIOUS_TOKEN_GRACE_MS = 10 * 60_000;

const STOP_WORDS = ['STOP', 'STOPALL', 'UNSUBSCRIBE', 'CANCEL', 'END', 'QUIT', 'إيقاف', 'الغاء', 'إلغاء'];
const START_WORDS = ['START', 'YES', 'UNSTOP', 'ابدأ'];

/** Upper case, the alef forms folded to one, trailing punctuation dropped: "Stop.", "ايقاف" and "إيقاف" are the same word. */
const fold = (s: string): string => s.trim().toUpperCase().replace(/[أإآ]/g, 'ا').replace(/[\s.!؟?،,]+$/u, '');
const STOP_SET = new Set(STOP_WORDS.map(fold));
const START_SET = new Set(START_WORDS.map(fold));

export type InboundKind = 'stop' | 'start' | 'other';

/** A reply is STOP or START only when the whole message is the word; "please stop sending" is just a reply staff read. */
export function classifyInbound(body: string): InboundKind {
  const w = fold(body);
  return STOP_SET.has(w) ? 'stop' : START_SET.has(w) ? 'start' : 'other';
}

/** The webhook's attachments (`NumMedia`, `MediaUrl<n>`, `MediaContentType<n>`; at most 10). The worker fetches only Twilio API URLs. */
export function inboundMedia(params: Record<string, unknown>): Array<{ url: string; contentType: string }> {
  const count = Math.min(Number(typeof params.NumMedia === 'string' ? params.NumMedia : 0) || 0, 10);
  const out: Array<{ url: string; contentType: string }> = [];
  for (let i = 0; i < count; i++) {
    const url = params[`MediaUrl${i}`];
    const contentType = params[`MediaContentType${i}`];
    if (typeof url === 'string' && url.length <= 500) out.push({ url, contentType: typeof contentType === 'string' ? contentType.slice(0, 100) : '' });
  }
  return out;
}

export type StatusOutcome = 'applied' | 'ignored_order' | 'duplicate' | 'ignored_status' | 'unknown_message' | 'not_applicable' | 'sid_mismatch' | 'ignored';

interface Tokens { current: string | null; previous: string | null; changedAt: Date | null }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const E164 = /^\+[1-9]\d{6,14}$/;
const AUTH_TOKEN = '/bms/twilio/auth-token' as const;

/**
 * Twilio's callbacks (design 5.3, 12.6, 12.8). The signature is the only authentication: it is checked over the public URL Twilio called
 * with the active Auth Token and, for 10 minutes after a change, the previous one. A webhook has no staff session, so what it writes goes
 * through database definer functions (migration 0059) that see every country.
 */
@Injectable()
export class HooksService {
  /** Replaced by tests that need a fixed clock. */
  now: () => Date = () => new Date();
  private cache?: { version: number; tokens: Tokens };

  constructor(
    @Inject(DB_TOKEN) private readonly db: Kysely<DB>,
    @Inject(SECRET_STORE) private readonly store: SecretStore,
    @Inject(MESSAGING_BASE_URL) private readonly baseUrl: string,
    @Inject(ConsentService) private readonly consent: ConsentService,
    @Inject(NotifyService) private readonly notify: NotifyService,
  ) {}

  /** True when `signature` is Twilio's signature of `<base URL><path and query>` and `params` under the active token (or the previous one, in its grace). */
  async verify(pathAndQuery: string, params: Record<string, unknown>, signature: string | undefined): Promise<boolean> {
    if (!signature) return false;
    const flat: Record<string, string> = {};
    for (const [k, v] of Object.entries(params)) {
      if (typeof v !== 'string') return false; // a repeated or nested field is not what Twilio sends
      flat[k] = v;
    }
    const url = `${this.baseUrl.replace(/\/$/, '')}${pathAndQuery}`;
    const t = await this.tokens();
    if (t.current && validateTwilioSignature(t.current, url, flat, signature)) return true;
    const inGrace = t.previous !== null && t.changedAt !== null && this.now().getTime() - t.changedAt.getTime() < PREVIOUS_TOKEN_GRACE_MS;
    return inGrace && validateTwilioSignature(t.previous!, url, flat, signature);
  }

  /** The active Auth Token and the one before it with when the change happened, cached until `config_version` moves. */
  private async tokens(): Promise<Tokens> {
    const row = (await sql<{ config_version: string; auth_token_version: number | null }>`
      select config_version::text, auth_token_version from messaging_config where id = 1`.execute(this.db)).rows[0];
    if (!row) return { current: null, previous: null, changedAt: null };
    const version = Number(row.config_version);
    if (this.cache?.version === version) return this.cache.tokens;
    const read = async (v: number | null): Promise<string | null> => {
      if (v === null) return null;
      const token = await this.store.get(AUTH_TOKEN, v);
      registerLogSecrets([token]);
      return token;
    };
    let current: string | null;
    try {
      current = await read(row.auth_token_version);
    } catch {
      throw new ServiceUnavailableException(); // cannot judge the signature: Twilio's callback is not accepted, and not answered 403 either
    }
    // The newest history row holding a different token; the row after it is when the current one was activated.
    const prev = (await sql<{ auth_token_version: number | null; changed_at: Date | null }>`
      select h.auth_token_version,
             (select min(n.activated_at) from messaging_config_history n where n.id > h.id) as changed_at
      from messaging_config_history h
      where h.auth_token_version is not null and h.auth_token_version is distinct from ${row.auth_token_version}::int
      order by h.id desc limit 1`.execute(this.db)).rows[0];
    let previous: string | null = null;
    try {
      previous = await read(prev?.auth_token_version ?? null);
    } catch {
      previous = null; // a version the store no longer has cannot be used
    }
    const tokens: Tokens = { current, previous, changedAt: prev?.changed_at ?? null };
    this.cache = { version, tokens };
    return tokens;
  }

  /** One status callback: `o` is the outbox id from our callback URL. Never throws for a callback about nothing we know; Twilio would only retry it. */
  async applyStatus(o: string | undefined, params: Record<string, unknown>): Promise<StatusOutcome> {
    const sid = typeof params.MessageSid === 'string' ? params.MessageSid : typeof params.SmsSid === 'string' ? params.SmsSid : '';
    const status = typeof params.MessageStatus === 'string' ? params.MessageStatus : typeof params.SmsStatus === 'string' ? params.SmsStatus : '';
    const error = typeof params.ErrorCode === 'string' && /^\d{1,8}$/.test(params.ErrorCode) ? params.ErrorCode : null;
    if (!sid || sid.length > 64 || !status || (o !== undefined && !UUID.test(o))) return 'ignored';
    const r = await sql<{ r: StatusOutcome }>`select app.apply_message_status(${o ?? null}::uuid, ${sid}, ${status.toLowerCase()}, ${error}) as r`.execute(this.db);
    return r.rows[0]!.r;
  }

  /**
   * One inbound message. STOP and START act on the consent log for the channel the reply came in on (the number is the sender's, WhatsApp
   * or SMS by the `whatsapp:` prefix); anything else is kept for the Messages page with no automatic answer.
   */
  async applyInbound(params: Record<string, unknown>): Promise<{ kind: InboundKind; persons: number } | 'ignored'> {
    const from = typeof params.From === 'string' ? params.From.trim() : '';
    const channel = from.startsWith('whatsapp:') ? 'whatsapp' : 'sms';
    const e164 = from.replace(/^whatsapp:/, '');
    const sid = typeof params.MessageSid === 'string' ? params.MessageSid : typeof params.SmsSid === 'string' ? params.SmsSid : '';
    const body = typeof params.Body === 'string' ? params.Body : '';
    if (!E164.test(e164) || !sid || sid.length > 64) return 'ignored';
    const kind = classifyInbound(body);
    if (kind === 'other') {
      const media = inboundMedia(params);
      // The attachments' copy job commits with the inbound row; a webhook Twilio repeats stores no new row and queues nothing.
      await this.db.transaction().execute(async (tx) => {
        const r = await sql<{ n: number }>`select app.store_inbound_message(${sid}, ${e164}, ${channel}, ${body}) as n`.execute(tx);
        if (media.length > 0 && r.rows[0]!.n > 0) await this.notify.queueInboundMedia(tx, { sid, media });
      });
      return { kind, persons: 0 };
    }
    return this.db.transaction().execute(async (tx) => {
      if (kind === 'stop') return { kind, persons: (await this.consent.applyStop(tx, { e164, channel })).personIds.length };
      await this.consent.applyStart(tx, { e164, channel });
      return { kind, persons: 0 };
    });
  }
}
