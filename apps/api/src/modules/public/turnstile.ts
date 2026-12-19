import type { ActiveConfig } from '@bms/messaging';

export const TURNSTILE_PORT = Symbol('BMS_TURNSTILE_PORT');

/** The human check of the public form (design 5.7). `ip` is the viewer's address as the limits count it. Never throws: a check that cannot be made is a failed check. */
export interface TurnstilePort {
  verify(token: string, ip: string): Promise<boolean>;
}

/** The token Cloudflare documents for tests; the fake accepts it and nothing else. */
export const TEST_TURNSTILE_TOKEN = 'XXXX.DUMMY.TOKEN.XXXX';

export class FakeTurnstile implements TurnstilePort {
  verify(token: string): Promise<boolean> {
    return Promise.resolve(token === TEST_TURNSTILE_TOKEN);
  }
}

const SITEVERIFY = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

type Fetch = (url: string, init: { method: string; body: URLSearchParams; signal: AbortSignal }) => Promise<{ ok: boolean; json(): Promise<unknown> }>;

/** Cloudflare's siteverify with the secret of the active config (SSM, by version: `/bms/turnstile/secret`). The secret and the token are never logged. */
export class LiveTurnstile implements TurnstilePort {
  constructor(
    private readonly config: { current(): Promise<Pick<ActiveConfig, 'turnstileSecret'>> },
    private readonly fetchFn: Fetch = fetch as unknown as Fetch,
    private readonly timeoutMs = 5000,
  ) {}

  async verify(token: string, ip: string): Promise<boolean> {
    try {
      const secret = (await this.config.current()).turnstileSecret;
      if (!secret) return false; // no secret configured: nobody passes
      const body = new URLSearchParams({ secret, response: token });
      if (ip && ip !== 'unknown') body.set('remoteip', ip);
      const res = await this.fetchFn(SITEVERIFY, { method: 'POST', body, signal: AbortSignal.timeout(this.timeoutMs) });
      if (!res.ok) return false;
      return (await res.json() as { success?: unknown }).success === true;
    } catch {
      return false;
    }
  }
}
