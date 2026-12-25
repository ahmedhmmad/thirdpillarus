import { createHmac, timingSafeEqual } from 'node:crypto';
import {
  type MediaFetch, type PermissionReport, type SendMessage, type SenderRecord, type TemplateRecord, type TemplateWhatsappState, type TwilioCreds, type TwilioEndpoint, type TwilioPort,
} from './twilio-port';

const API = 'https://api.twilio.com/2010-04-01';
const CONTENT = 'https://content.twilio.com/v1';
const MESSAGING = 'https://messaging.twilio.com';
const TIMEOUT_MS = 10_000;
const MAX_PAGES = 50;

/**
 * Twilio's request signature: base64 HMAC-SHA1, keyed by the Auth Token, over the full URL followed by every POST
 * parameter as name then value, sorted by name.
 */
export function twilioSignature(authToken: string, url: string, params: Record<string, string>): string {
  const data = Object.keys(params).sort().reduce((acc, k) => acc + k + params[k], url);
  return createHmac('sha1', authToken).update(data, 'utf8').digest('base64');
}

export function validateTwilioSignature(authToken: string, url: string, params: Record<string, string>, signature: string): boolean {
  const a = Buffer.from(twilioSignature(authToken, url, params));
  const b = Buffer.from(signature);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Twilio answered with a non-2xx status. The body is never kept (it can echo request values). */
export class TwilioHttpError extends Error {
  /** code: Twilio's own error number from the reply (e.g. 21408), when it gave one. */
  constructor(readonly status: number, readonly url: string, readonly code: number | null = null) {
    super(`Twilio answered ${status}${code ? ` (${code})` : ''} for ${url.split('?')[0]}`);
    this.name = 'TwilioHttpError';
  }
}

type Json = Record<string, unknown>;
const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);

/** Twilio approval states -> ours. Received/pending are in review; no WhatsApp approval request at all is "not_submitted" (SMS can still use it). */
function whatsappState(approval: unknown): TemplateWhatsappState {
  const status = str((approval as { whatsapp?: { status?: unknown } } | null | undefined)?.whatsapp?.status);
  switch (status) {
    case 'approved': case 'rejected': case 'paused': case 'disabled': return status;
    case 'pending': case 'received': return 'pending';
    case null: return 'not_submitted';
    default: return 'missing';
  }
}

export class FetchTwilio implements TwilioPort {
  constructor(private readonly doFetch: typeof fetch = fetch) {}

  private async call(url: string, user: string, secret: string, init: { method?: 'GET' | 'POST' | 'DELETE'; form?: URLSearchParams } = {}): Promise<{ status: number; json: () => Promise<Json> }> {
    const res = await this.doFetch(url, {
      method: init.method ?? 'GET',
      headers: {
        Authorization: `Basic ${Buffer.from(`${user}:${secret}`).toString('base64')}`,
        ...(init.form ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
      },
      body: init.form?.toString(),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    return { status: res.status, json: () => res.json() as Promise<Json> };
  }

  private async status(url: string, user: string, secret: string): Promise<number> {
    const res = await this.doFetch(url, {
      headers: { Authorization: `Basic ${Buffer.from(`${user}:${secret}`).toString('base64')}` },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    await res.body?.cancel();
    return res.status;
  }

  private async getJson(c: TwilioCreds, url: string): Promise<Json> {
    const r = await this.call(url, c.apiKeySid, c.apiKeySecret);
    if (r.status < 200 || r.status >= 300) throw new TwilioHttpError(r.status, url);
    return r.json();
  }

  /** Every page of a list: `key` names the array; the next page is `next_page_uri` (2010 API) or `meta.next_page_url` (v1 APIs). */
  private async list(c: TwilioCreds, first: string, key: string, origin: string): Promise<Json[]> {
    const out: Json[] = [];
    let url: string | null = first;
    for (let page = 0; url && page < MAX_PAGES; page++) {
      const body: Json = await this.getJson(c, url);
      out.push(...((body[key] as Json[] | undefined) ?? []));
      const next: string | null = str(body.next_page_uri) ?? str((body.meta as Json | undefined)?.next_page_url);
      url = next ? (next.startsWith('http') ? next : `${origin}${next}`) : null;
    }
    return out;
  }

  async checkApiKey(c: TwilioCreds): Promise<PermissionReport> {
    const acct = encodeURIComponent(c.accountSid);
    const calls: Array<[TwilioEndpoint, string]> = [
      // Not /Accounts/<sid>.json: Twilio never lets an API key (Standard or Restricted) read the account itself, only the Auth Token
      // can, and checkAuthToken already does. Probing it here refused every working key.
      ['messages', `${API}/Accounts/${acct}/Messages.json?PageSize=1`],
      ['content', `${CONTENT}/Content?PageSize=1`],
      ['incoming_phone_numbers', `${API}/Accounts/${acct}/IncomingPhoneNumbers.json?PageSize=1`],
      ['messaging_services', `${MESSAGING}/v1/Services?PageSize=1`],
      // The sync lists WhatsApp senders here, so a key that cannot would pass every other check and still fail the sync.
      ['whatsapp_senders', `${MESSAGING}/v2/Channels/Senders?Channel=whatsapp&PageSize=1`],
    ];
    return Promise.all(calls.map(async ([endpoint, url]) => {
      const status = await this.status(url, c.apiKeySid, c.apiKeySecret);
      return { endpoint, ok: status >= 200 && status < 300, status };
    }));
  }

  async checkAuthToken(c: { accountSid: string; authToken: string }): Promise<{ ok: boolean; status: number }> {
    const status = await this.status(`${API}/Accounts/${encodeURIComponent(c.accountSid)}.json`, c.accountSid, c.authToken);
    return { ok: status >= 200 && status < 300, status };
  }

  signatureSelfTest(authToken: string): boolean {
    const url = 'https://example.invalid/twilio/status?o=self-test';
    const params = { MessageSid: 'SM0', MessageStatus: 'delivered' };
    return validateTwilioSignature(authToken, url, params, twilioSignature(authToken, url, params));
  }

  async listSenders(c: TwilioCreds): Promise<SenderRecord[]> {
    const acct = encodeURIComponent(c.accountSid);
    const [whatsapp, numbers, services] = await Promise.all([
      this.list(c, `${MESSAGING}/v2/Channels/Senders?Channel=whatsapp&PageSize=100`, 'senders', MESSAGING),
      this.list(c, `${API}/Accounts/${acct}/IncomingPhoneNumbers.json?PageSize=100`, 'incoming_phone_numbers', 'https://api.twilio.com'),
      this.list(c, `${MESSAGING}/v1/Services?PageSize=100`, 'services', MESSAGING),
    ]);
    const out: SenderRecord[] = [];
    for (const s of whatsapp) {
      const sid = str(s.sid);
      if (sid) out.push({ sid, kind: 'whatsapp', address: str(s.sender_id)?.replace(/^whatsapp:/, '') ?? null });
    }
    for (const n of numbers) {
      const sid = str(n.sid);
      if (sid) out.push({ sid, kind: 'sms_number', address: str(n.phone_number) });
    }
    for (const s of services) {
      const sid = str(s.sid);
      if (!sid) continue;
      out.push({ sid, kind: 'messaging_service', address: str(s.friendly_name) });
      for (const a of await this.list(c, `${MESSAGING}/v1/Services/${encodeURIComponent(sid)}/AlphaSenders?PageSize=100`, 'alpha_senders', MESSAGING)) {
        const asid = str(a.sid);
        if (asid) out.push({ sid: asid, kind: 'sms_alpha', address: str(a.alpha_sender) });
      }
    }
    return out;
  }

  async listTemplates(c: TwilioCreds): Promise<TemplateRecord[]> {
    const rows = await this.list(c, `${CONTENT}/ContentAndApprovals?PageSize=100`, 'contents', 'https://content.twilio.com');
    const out: TemplateRecord[] = [];
    for (const r of rows) {
      const contentSid = str(r.sid);
      if (!contentSid) continue;
      const types = (r.types ?? {}) as Record<string, { body?: unknown } | undefined>;
      const body = str(types['twilio/text']?.body) ?? str(Object.values(types).find((t) => typeof t?.body === 'string')?.body);
      out.push({
        contentSid,
        name: str(r.friendly_name) ?? contentSid,
        language: str(r.language) ?? 'en',
        variables: Object.keys((r.variables ?? {}) as Json),
        body,
        whatsappState: whatsappState(r.approval_requests),
      });
    }
    return out;
  }

  async send(c: TwilioCreds, m: SendMessage): Promise<{ sid: string; status: string }> {
    const addr = (v: string): string => (m.channel === 'whatsapp' && !v.startsWith('whatsapp:') ? `whatsapp:${v}` : v);
    // A free text goes as Body (WhatsApp takes it only inside the 24-hour window); a template as ContentSid and its variables.
    // A messaging service sender (MG...) goes in MessagingServiceSid; anything else is a From address.
    const form = new URLSearchParams(m.body !== undefined
      ? { To: addr(m.to), Body: m.body, StatusCallback: m.statusCallback }
      : { To: addr(m.to), ContentSid: m.contentSid, ContentVariables: JSON.stringify(m.variables), StatusCallback: m.statusCallback });
    form.set(/^MG[0-9a-f]{32}$/i.test(m.from) ? 'MessagingServiceSid' : 'From', /^MG[0-9a-f]{32}$/i.test(m.from) ? m.from : addr(m.from));
    const url = `${API}/Accounts/${encodeURIComponent(c.accountSid)}/Messages.json`;
    const r = await this.call(url, c.apiKeySid, c.apiKeySecret, { method: 'POST', form });
    if (r.status < 200 || r.status >= 300) {
      const body = (await r.json().catch(() => ({}))) as Json;
      throw new TwilioHttpError(r.status, url, typeof body.code === 'number' ? body.code : null);
    }
    const b = await r.json();
    return { sid: str(b.sid) ?? '', status: str(b.status) ?? 'queued' };
  }

  async fetchMessage(c: TwilioCreds, sid: string): Promise<{ sid: string; status: string; price: string | null; priceUnit: string | null; errorCode: number | null }> {
    const b = await this.getJson(c, `${API}/Accounts/${encodeURIComponent(c.accountSid)}/Messages/${encodeURIComponent(sid)}.json`);
    return {
      sid: str(b.sid) ?? sid, status: str(b.status) ?? 'unknown', price: str(b.price), priceUnit: str(b.price_unit),
      errorCode: typeof b.error_code === 'number' ? b.error_code : null,
    };
  }

  async listMessages(c: TwilioCreds, q: { to: string; from: string; after: Date; before: Date; channel?: 'whatsapp' | 'sms' }): Promise<Array<{ sid: string; status: string; dateCreated: Date; contentSid?: string; body?: string }>> {
    const addr = (v: string): string => (q.channel === 'whatsapp' && !v.startsWith('whatsapp:') ? `whatsapp:${v}` : v);
    // Twilio filters by sent date at day granularity, so ask for the days around the window and cut exactly here.
    const day = (d: Date): string => d.toISOString().slice(0, 10);
    const params = new URLSearchParams({ To: addr(q.to), From: addr(q.from), 'DateSent>': day(new Date(q.after.getTime() - 86_400_000)), 'DateSent<': day(new Date(q.before.getTime() + 86_400_000)), PageSize: '100' });
    const rows = await this.list(c, `${API}/Accounts/${encodeURIComponent(c.accountSid)}/Messages.json?${params}`, 'messages', 'https://api.twilio.com');
    return rows
      .map((r) => ({ sid: str(r.sid) ?? '', status: str(r.status) ?? 'unknown', dateCreated: new Date(str(r.date_created) ?? NaN), ...(str(r.content_sid) ? { contentSid: str(r.content_sid)! } : {}), ...(str(r.body) !== null ? { body: str(r.body)! } : {}) }))
      .filter((m) => m.sid && m.dateCreated >= q.after && m.dateCreated <= q.before);
  }

  /** The URL comes from the webhook: only Twilio's own API host gets the API key. */
  private mediaUrl(url: string): string {
    if (!/^https:\/\/api\.twilio\.com\/2010-04-01\//.test(url)) throw new Error('not a Twilio media URL');
    return url;
  }

  async fetchMedia(c: TwilioCreds, url: string, maxBytes: number): Promise<MediaFetch> {
    // Twilio answers with a redirect to the file; fetch drops the Authorization header when the redirect leaves Twilio's host.
    const res = await this.doFetch(this.mediaUrl(url), {
      headers: { Authorization: `Basic ${Buffer.from(`${c.apiKeySid}:${c.apiKeySecret}`).toString('base64')}` },
      signal: AbortSignal.timeout(30_000),
    });
    // The media URL names the account and message: errors say only 'media', so it never reaches job output or logs.
    if (res.status < 200 || res.status >= 300) {
      await res.body?.cancel();
      throw new TwilioHttpError(res.status, 'media');
    }
    // Never more than the limit in memory: a declared size over it is refused unread, an undeclared one is cut as it passes.
    if (Number(res.headers.get('content-length') ?? 0) > maxBytes) {
      await res.body?.cancel();
      return { tooLarge: true };
    }
    const chunks: Uint8Array[] = [];
    let size = 0;
    if (res.body) {
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > maxBytes) {
          await reader.cancel();
          return { tooLarge: true };
        }
        chunks.push(value);
      }
    }
    return { body: Buffer.concat(chunks), contentType: res.headers.get('content-type') };
  }

  async deleteMedia(c: TwilioCreds, url: string): Promise<void> {
    const r = await this.call(this.mediaUrl(url), c.apiKeySid, c.apiKeySecret, { method: 'DELETE' });
    if (r.status === 404 || (r.status >= 200 && r.status < 300)) return;
    throw new TwilioHttpError(r.status, 'media');
  }

  async deleteMessage(c: TwilioCreds, sid: string): Promise<void> {
    const r = await this.call(`${API}/Accounts/${encodeURIComponent(c.accountSid)}/Messages/${encodeURIComponent(sid)}.json`, c.apiKeySid, c.apiKeySecret, { method: 'DELETE' });
    if (r.status === 404 || (r.status >= 200 && r.status < 300)) return;
    throw new TwilioHttpError(r.status, 'message');
  }
}
