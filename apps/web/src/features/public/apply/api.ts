import type { ApplyConfig, Draft, FormOverrides } from './types';

/** The test token the server's fake accepts (and Cloudflare documents). Used only when the page has no site key, i.e. a staging build with the fake check. */
export const TEST_TOKEN = 'XXXX.DUMMY.TOKEN.XXXX';

export class ApplyError extends Error {
  constructor(readonly status: number, readonly code: string, readonly body: Record<string, unknown> = {}) {
    super(code);
  }
}

const base = (cc: string): string => `/api/public/apply/${encodeURIComponent(cc)}`;

/** Cookies must travel (the draft id is an HttpOnly cookie): `same-origin`, never to another site. Nothing is cached or kept by the browser. */
async function call<T>(path: string, init: { method: 'GET' | 'POST'; csrf?: string; body?: unknown }): Promise<T> {
  const res = await fetch(path, {
    method: init.method,
    headers: { ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}), ...(init.csrf ? { 'x-bms-csrf': init.csrf } : {}) },
    ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
    cache: 'no-store', credentials: 'same-origin', referrerPolicy: 'no-referrer',
  });
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    const retry = Number(res.headers.get('retry-after') ?? '');
    throw new ApplyError(res.status, typeof body.code === 'string' ? body.code : 'error', { ...body, ...(Number.isFinite(retry) && retry > 0 ? { retryAfterSeconds: retry } : {}) });
  }
  return body as T;
}

export const getConfig = (cc: string): Promise<ApplyConfig> => call(`${base(cc)}/config`, { method: 'GET' });
/** The saved draft and the form it shows: its own version's settings, or for a new application the published version's. */
export const getDraft = (cc: string): Promise<{ draft: Draft | null; savedAt?: string; formVersion?: number | null; overrides?: FormOverrides }> => call(`${base(cc)}/draft`, { method: 'GET' });
/** The published form settings of a country ({version: null, overrides: {}} when none is published). */
export const getForm = (cc: string): Promise<{ version: number | null; overrides: FormOverrides }> => call(`/api/public/form/${encodeURIComponent(cc)}`, { method: 'GET' });
export const saveDraft = (cc: string, csrf: string, draft: Draft): Promise<{ saved: true }> => call(`${base(cc)}/draft`, { method: 'POST', csrf, body: draft });
export const submitApplication = (cc: string, csrf: string, submitKey: string, turnstileToken: string): Promise<{ reference: string; households: number }> =>
  call(`${base(cc)}/submit`, { method: 'POST', csrf, body: { submitKey, turnstileToken } });

/** `/apply/i#<token>`: the token travels in the body (never the URL); the answer sets the draft cookie and names the country to continue in. */
export const openInvitation = (token: string): Promise<{ countryCode: string; language: 'ar' | 'en'; earlierAnswersExpired: boolean; resumed: boolean }> =>
  call('/api/public/apply/invitation/open', { method: 'POST', body: { token } });
