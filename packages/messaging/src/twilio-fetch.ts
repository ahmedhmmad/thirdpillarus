import { createHmac, timingSafeEqual } from 'node:crypto';
import type { PermissionReport, TwilioEndpoint, TwilioPort } from './twilio-port';

const API = 'https://api.twilio.com/2010-04-01';
const TIMEOUT_MS = 10_000;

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

export class FetchTwilio implements TwilioPort {
  constructor(private readonly doFetch: typeof fetch = fetch) {}

  private async status(url: string, user: string, secret: string): Promise<number> {
    const res = await this.doFetch(url, {
      headers: { Authorization: `Basic ${Buffer.from(`${user}:${secret}`).toString('base64')}` },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    await res.body?.cancel();
    return res.status;
  }

  async checkApiKey(c: { accountSid: string; apiKeySid: string; apiKeySecret: string }): Promise<PermissionReport> {
    const acct = encodeURIComponent(c.accountSid);
    const calls: Array<[TwilioEndpoint, string]> = [
      ['account', `${API}/Accounts/${acct}.json`],
      ['messages', `${API}/Accounts/${acct}/Messages.json?PageSize=1`],
      ['content', 'https://content.twilio.com/v1/Content?PageSize=1'],
      ['incoming_phone_numbers', `${API}/Accounts/${acct}/IncomingPhoneNumbers.json?PageSize=1`],
      ['messaging_services', 'https://messaging.twilio.com/v1/Services?PageSize=1'],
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
}
