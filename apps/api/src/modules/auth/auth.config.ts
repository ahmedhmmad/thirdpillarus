import type { Jwks } from 'aws-jwt-verify/jwk';

export interface Clock {
  now(): Date;
}
export const CLOCK = Symbol('BMS_CLOCK');
export const systemClock: Clock = { now: () => new Date() };

export interface AuthOptions {
  userPoolId: string;
  clientId: string;
  region: string;
  /** Pre-seeded JWKS (tests); when absent the verifier fetches the pool's published keys. */
  jwks?: Jwks;
  clock?: Clock;
}
export const AUTH_OPTIONS = Symbol('BMS_AUTH_OPTIONS');

export const SESSION_COOKIE = 'bms_session';
export const CSRF_COOKIE = 'bms_csrf';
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
  return { userPoolId, clientId, region };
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
