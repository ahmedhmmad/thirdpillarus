import { randomUUID } from 'node:crypto';
import { twilioSignature, validateTwilioSignature } from './twilio-fetch';
import type { MediaFetch, PermissionReport, SendMessage, SenderRecord, TemplateRecord, TwilioCreds, TwilioEndpoint, TwilioPort } from './twilio-port';

const ENDPOINTS: TwilioEndpoint[] = ['messages', 'content', 'incoming_phone_numbers', 'messaging_services', 'whatsapp_senders'];

type FakeMessage = { sid: string; status: string; price: string | null; priceUnit: string | null; errorCode: number | null; dateCreated: Date; to: string; from: string; contentSid?: string; body?: string };

/**
 * Scriptable Twilio for tests: everything is accepted until told otherwise. Per endpoint, or for one secret value
 * (as if Twilio revoked it). Records every credential it was asked about, so tests can see what was checked.
 */
export class FakeTwilio implements TwilioPort {
  private readonly refused = new Map<TwilioEndpoint, number>();
  private readonly revoked = new Set<string>();
  private authTokenStatus: number | null = null;
  /** Make the self test fail, as if the signature code were broken. */
  breakSignatureSelfTest = false;
  readonly checked: Array<{ kind: 'api_key' | 'auth_token'; secret: string }> = [];
  /** What Twilio holds now: tests change these between syncs. */
  senders: SenderRecord[] = [];
  templates: TemplateRecord[] = [];
  /** When set, listing senders or templates fails with this error (Twilio down, rate limited). */
  listError: Error | null = null;
  /** Every send; a free text has its `body`, no `contentSid` and empty `variables`. */
  readonly sent: Array<{ sid: string; from: string; to: string; contentSid?: string; variables: Record<string, string>; body?: string; statusCallback: string; channel: 'whatsapp' | 'sms' }> = [];
  readonly messages = new Map<string, FakeMessage>();
  /** Reply attachments Twilio holds, by media URL; a delete removes one and is recorded. */
  readonly media = new Map<string, { body: Buffer; contentType: string }>();
  readonly mediaDeleted: string[] = [];
  readonly messagesDeleted: string[] = [];
  /** When set, deleting media fails with this error. */
  mediaDeleteError: Error | null = null;
  messageDeleteError: Error | null = null;

  /** Make `endpoint` answer `status` (default 403) to every API key check. */
  refuse(endpoint: TwilioEndpoint, status = 403): this {
    this.refused.set(endpoint, status);
    return this;
  }

  /** Make every Auth Token check answer `status`. */
  refuseAuthToken(status: number): this {
    this.authTokenStatus = status;
    return this;
  }

  /** Make all checks with this secret value answer 401, as if Twilio had revoked it. */
  revoke(secret: string): this {
    this.revoked.add(secret);
    return this;
  }

  accept(): this {
    this.refused.clear();
    this.revoked.clear();
    this.authTokenStatus = null;
    this.breakSignatureSelfTest = false;
    this.listError = null;
    this.senders = [];
    this.templates = [];
    this.sent.length = 0;
    this.messages.clear();
    return this;
  }

  checkApiKey(c: { accountSid: string; apiKeySid: string; apiKeySecret: string }): Promise<PermissionReport> {
    this.checked.push({ kind: 'api_key', secret: c.apiKeySecret });
    const revoked = this.revoked.has(c.apiKeySecret);
    return Promise.resolve(ENDPOINTS.map((endpoint) => {
      const status = revoked ? 401 : this.refused.get(endpoint) ?? 200;
      return { endpoint, ok: status >= 200 && status < 300, status };
    }));
  }

  checkAuthToken(c: { accountSid: string; authToken: string }): Promise<{ ok: boolean; status: number }> {
    this.checked.push({ kind: 'auth_token', secret: c.authToken });
    const status = this.authTokenStatus ?? (this.revoked.has(c.authToken) ? 401 : 200);
    return Promise.resolve({ ok: status >= 200 && status < 300, status });
  }

  signatureSelfTest(authToken: string): boolean {
    if (this.breakSignatureSelfTest) return false;
    const url = 'https://example.invalid/twilio/status?o=self-test';
    return validateTwilioSignature(authToken, url, {}, twilioSignature(authToken, url, {}));
  }

  listSenders(): Promise<SenderRecord[]> {
    return this.listError ? Promise.reject(this.listError) : Promise.resolve(this.senders.map((s) => ({ ...s })));
  }

  listTemplates(): Promise<TemplateRecord[]> {
    return this.listError ? Promise.reject(this.listError) : Promise.resolve(this.templates.map((t) => ({ ...t, variables: [...t.variables] })));
  }

  send(_c: TwilioCreds, m: SendMessage): Promise<{ sid: string; status: string }> {
    // random, so a restarted worker never repeats an SID already stored
    const sid = `SM${randomUUID().replace(/-/g, '')}`;
    const { contentSid, variables, body, ...rest } = m;
    this.sent.push({ sid, ...rest, ...(body !== undefined ? { body, variables: {} } : { contentSid, variables: variables ?? {} }) });
    this.messages.set(sid, { sid, status: 'queued', price: null, priceUnit: null, errorCode: null, dateCreated: new Date(), to: m.to, from: m.from, ...(contentSid ? { contentSid } : {}), ...(body !== undefined ? { body } : {}) });
    return Promise.resolve({ sid, status: 'queued' });
  }

  fetchMessage(c: TwilioCreds, sid: string): Promise<{ sid: string; status: string; price: string | null; priceUnit: string | null; errorCode: number | null }> {
    const m = this.messages.get(sid);
    return m ? Promise.resolve({ sid, status: m.status, price: m.price, priceUnit: m.priceUnit, errorCode: m.errorCode }) : Promise.reject(new Error(`no message ${sid}`));
  }

  listMessages(c: TwilioCreds, q: { to: string; from: string; after: Date; before: Date; channel?: 'whatsapp' | 'sms' }): Promise<Array<{ sid: string; status: string; dateCreated: Date; contentSid?: string; body?: string }>> {
    return Promise.resolve([...this.messages.values()]
      .filter((m) => m.to === q.to && m.from === q.from && m.dateCreated >= q.after && m.dateCreated <= q.before)
      .map((m) => ({ sid: m.sid, status: m.status, dateCreated: m.dateCreated, ...(m.contentSid ? { contentSid: m.contentSid } : {}), ...(m.body !== undefined ? { body: m.body } : {}) })));
  }

  fetchMedia(_c: TwilioCreds, url: string, maxBytes: number): Promise<MediaFetch> {
    const m = this.media.get(url);
    if (m && m.body.length > maxBytes) return Promise.resolve({ tooLarge: true });
    return m ? Promise.resolve({ body: m.body, contentType: m.contentType }) : Promise.reject(new Error(`no media ${url}`));
  }

  deleteMedia(_c: TwilioCreds, url: string): Promise<void> {
    if (this.mediaDeleteError) return Promise.reject(this.mediaDeleteError);
    this.media.delete(url);
    this.mediaDeleted.push(url);
    return Promise.resolve();
  }

  deleteMessage(_c: TwilioCreds, sid: string): Promise<void> {
    if (this.messageDeleteError) return Promise.reject(this.messageDeleteError);
    this.messages.delete(sid);
    this.messagesDeleted.push(sid);
    return Promise.resolve();
  }
}
