import type { Jwks } from 'aws-jwt-verify/jwk';

export interface Clock {
  now(): Date;
}
export const CLOCK = Symbol('BMS_CLOCK');
export const systemClock: Clock = { now: () => new Date() };

export interface AuthOptions {
  userPoolId: string;
  clientId: string;
  /** The field app's Cognito client (COGNITO_FIELD_CLIENT_ID). Optional: without it only the web client's tokens are accepted. */
  fieldClientId?: string;
  region: string;
  /** Pre-seeded JWKS (tests); when absent the verifier fetches the pool's published keys. */
  jwks?: Jwks;
  clock?: Clock;
}
export const AUTH_OPTIONS = Symbol('BMS_AUTH_OPTIONS');

// Names are fixed: the web client reads bms_csrf. They are not address-dependent.
export const SESSION_COOKIE = 'bms_session';
export const CSRF_COOKIE = 'bms_csrf';

/**
 * Optional cookie Domain attribute from COOKIE_DOMAIN. Unset (the default and recommended) means host-only cookies for
 * whatever host the viewer used (the CloudFront domain today, the app domain later), so no address is baked in.
 */
export function cookieDomainFromEnv(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const d = env.COOKIE_DOMAIN?.trim();
  if (!d) return undefined;
  if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/i.test(d)) throw new Error(`Invalid COOKIE_DOMAIN: ${d}`);
  return d;
}

/** Set-Cookie value. Always Secure: viewers reach the app over HTTPS through CloudFront in every origin mode. */
export function buildCookie(
  name: string,
  value: string,
  opts: { httpOnly: boolean; maxAge?: number; domain?: string },
): string {
  return [
    `${name}=${value}`,
    'Path=/',
    ...(opts.domain ? [`Domain=${opts.domain}`] : []),
    ...(opts.httpOnly ? ['HttpOnly'] : []),
    'Secure',
    'SameSite=Lax',
    ...(opts.maxAge === undefined ? [] : [`Max-Age=${opts.maxAge}`]),
  ].join('; ');
}
export const IDLE_TIMEOUT_MS = 30 * 60_000;
/** Absolute session lifetime from creation, regardless of activity. */
export const ABSOLUTE_LIFETIME_MS = 12 * 60 * 60_000;
export const RECHECK_MS = 60_000;

export function authOptionsFromEnv(env: NodeJS.ProcessEnv = process.env): AuthOptions {
  const userPoolId = env.COGNITO_USER_POOL_ID;
  const clientId = env.COGNITO_CLIENT_ID;
  const region = env.AWS_REGION ?? userPoolId?.split('_')[0];
  if (!userPoolId || !clientId || !region) {
    throw new Error('COGNITO_USER_POOL_ID, COGNITO_CLIENT_ID and AWS_REGION are required');
  }
  const fieldClientId = env.COGNITO_FIELD_CLIENT_ID?.trim() || undefined;
  if (!fieldClientId) {
    console.warn('COGNITO_FIELD_CLIENT_ID is not set: only web sign-in tokens are accepted; the field app cannot sign in.');
  }
  return { userPoolId, clientId, fieldClientId, region };
}

/** Minimal Cookie header parser (no cookie-parser dependency). */
export function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (header ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    if (k && !(k in out)) out[k] = part.slice(i + 1).trim();
  }
  return out;
}
