import type { ActiveConfig } from '@bms/messaging';

export const TURNSTILE_PORT = Symbol('BMS_TURNSTILE_PORT');

/**
 * The answer of a human check. `unavailable` is not the family's fault (no secret configured, Cloudflare unreachable or failing): the
 * submit is refused with a different message and nothing is counted against the viewer's address. Nothing here ever lets a request through
 * unless the check said `ok`.
 */
export type HumanCheck = 'ok' | 'failed' | 'unavailable';

/** The human check of the public form (design 5.7). `ip` is the viewer's address as the limits count it. Never throws. */
export interface TurnstilePort {
  verify(token: string, ip: string): Promise<HumanCheck>;
}

/** The token Cloudflare documents for tests; the fake accepts it (as many times as it is sent). */
export const TEST_TURNSTILE_TOKEN = 'XXXX.DUMMY.TOKEN.XXXX';

/**
 * Test and development only. The bare test token always passes. `XXXX.DUMMY.TOKEN.XXXX#<id>` passes once per id, as a real token does
 * (a second use fails), and `#unavailable` answers "unavailable". Anything else fails.
 */
export class FakeTurnstile implements TurnstilePort {
  private readonly used = new Set<string>();

  verify(token: string): Promise<HumanCheck> {
    if (token === TEST_TURNSTILE_TOKEN) return Promise.resolve('ok');
    if (token === `${TEST_TURNSTILE_TOKEN}#unavailable`) return Promise.resolve('unavailable');
    if (token.startsWith(`${TEST_TURNSTILE_TOKEN}#`)) {
      if (this.used.has(token)) return Promise.resolve('failed');
      this.used.add(token);
      return Promise.resolve('ok');
    }
    return Promise.resolve('failed');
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

  async verify(token: string, ip: string): Promise<HumanCheck> {
    try {
      const secret = (await this.config.current()).turnstileSecret;
      if (!secret) return 'unavailable'; // no secret active: applications cannot be checked, so none are accepted
      const body = new URLSearchParams({ secret, response: token });
      if (ip && ip !== 'unknown') body.set('remoteip', ip);
      const res = await this.fetchFn(SITEVERIFY, { method: 'POST', body, signal: AbortSignal.timeout(this.timeoutMs) });
      if (!res.ok) return 'unavailable';
      const out = (await res.json()) as { success?: unknown; 'error-codes'?: unknown };
      if (out.success === true) return 'ok';
      const codes = Array.isArray(out['error-codes']) ? out['error-codes'] : [];
      // the secret itself is refused, or Cloudflare failed: not the family's doing
      return codes.some((c) => c === 'internal-error' || c === 'invalid-input-secret' || c === 'missing-input-secret') ? 'unavailable' : 'failed';
    } catch {
      return 'unavailable';
    }
  }
}

/**
 * Which check runs. The fake is allowed only when NODE_ENV is `test` or `development`: any other value, or none, is production and the live
 * check runs whatever TURNSTILE_MODE says (staging uses Cloudflare's published test keys through the live path).
 */
export function turnstileMode(env: NodeJS.ProcessEnv = process.env): 'live' | 'fake' {
  return env.NODE_ENV === 'test' || env.NODE_ENV === 'development' ? (env.TURNSTILE_MODE === 'live' ? 'live' : 'fake') : 'live';
}
