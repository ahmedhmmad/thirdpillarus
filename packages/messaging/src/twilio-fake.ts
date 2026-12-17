import { twilioSignature, validateTwilioSignature } from './twilio-fetch';
import type { PermissionReport, TwilioEndpoint, TwilioPort } from './twilio-port';

const ENDPOINTS: TwilioEndpoint[] = ['account', 'messages', 'content', 'incoming_phone_numbers', 'messaging_services'];

/**
 * Scriptable Twilio for tests: everything is accepted until told otherwise. Per endpoint, or for one secret value
 * (as if Twilio revoked it). Records every credential it was asked about, so tests can see what was checked.
 */
export class FakeTwilio implements TwilioPort {
  private readonly refused = new Map<TwilioEndpoint, number>();
  private readonly revoked = new Set<string>();
  /** Make the self test fail, as if the signature code were broken. */
  breakSignatureSelfTest = false;
  readonly checked: Array<{ kind: 'api_key' | 'auth_token'; secret: string }> = [];

  /** Make `endpoint` answer `status` (default 403) to every API key check. */
  refuse(endpoint: TwilioEndpoint, status = 403): this {
    this.refused.set(endpoint, status);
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
    this.breakSignatureSelfTest = false;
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
    const status = this.revoked.has(c.authToken) ? 401 : 200;
    return Promise.resolve({ ok: status === 200, status });
  }

  signatureSelfTest(authToken: string): boolean {
    if (this.breakSignatureSelfTest) return false;
    const url = 'https://example.invalid/twilio/status?o=self-test';
    return validateTwilioSignature(authToken, url, {}, twilioSignature(authToken, url, {}));
  }
}
