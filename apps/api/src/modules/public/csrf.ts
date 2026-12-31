import { randomBytes, timingSafeEqual } from 'node:crypto';

/** The double-submit pair of the public form: an HttpOnly cookie the page never reads, and the same value in a header the page sends (from the config answer). */
export const PUBLIC_CSRF_COOKIE = 'bms_csrf';
export const PUBLIC_CSRF_HEADER = 'x-bms-csrf';
export const DRAFT_COOKIE = 'bms_draft';
/** Both cookies are for the public API only: the staff app's own bms_csrf (path /) is a different cookie and never satisfies this check. */
export const PUBLIC_COOKIE_PATH = '/api/public';
export const DRAFT_DAYS = 7;

export const newCsrfToken = (): string => randomBytes(32).toString('base64url');

/** Every value the Cookie header carries under `name` (a browser can send two cookies of one name with different paths). */
export function cookieValues(header: string | string[] | undefined, name: string): string[] {
  const raw = Array.isArray(header) ? header.join('; ') : header ?? '';
  const out: string[] = [];
  for (const part of raw.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    if (part.slice(0, i).trim() === name) out.push(part.slice(i + 1).trim());
  }
  return out;
}

const safeEq = (a: string, b: string): boolean => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

/** The header must be present, long enough to be one of ours, and equal to a bms_csrf cookie. */
export function csrfOk(cookieHeader: string | string[] | undefined, headerValue: string | string[] | undefined): boolean {
  const presented = typeof headerValue === 'string' ? headerValue.trim() : '';
  if (presented.length < 32) return false;
  let ok = false;
  for (const c of cookieValues(cookieHeader, PUBLIC_CSRF_COOKIE)) ok = safeEq(presented, c) || ok;
  return ok;
}

/** The request's Origin must be exactly the app's origin (scheme, host, port). A missing Origin fails: the page always sends one on a POST. */
export function originOk(origin: string | string[] | undefined, allowed: string): boolean {
  return typeof origin === 'string' && origin === allowed;
}

export const csrfCookie = (value: string): string => `${PUBLIC_CSRF_COOKIE}=${value}; Path=${PUBLIC_COOKIE_PATH}; HttpOnly; Secure; SameSite=Strict; Max-Age=${DRAFT_DAYS * 86400}`;
export const draftCookie = (id: string, seconds = DRAFT_DAYS * 86400): string => `${DRAFT_COOKIE}=${id}; Path=${PUBLIC_COOKIE_PATH}; HttpOnly; Secure; SameSite=Strict; Max-Age=${seconds}`;
export const clearedDraftCookie = (): string => `${DRAFT_COOKIE}=; Path=${PUBLIC_COOKIE_PATH}; HttpOnly; Secure; SameSite=Strict; Max-Age=0`;
