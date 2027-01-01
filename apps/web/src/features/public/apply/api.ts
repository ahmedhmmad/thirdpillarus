import type { EmailStopView, PublicSubmitInput, PublicUploadSlot, UploadLinkView } from '@bms/shared/src/schemas/public-application';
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
export interface Sent { reference: string; households: number; uploads: PublicUploadSlot[] }
/** The medical answers go with the submit only: no draft ever holds them. `wakalahVersion` is the wording the family read. */
export const submitApplication = (cc: string, csrf: string, body: PublicSubmitInput): Promise<Sent> => call(`${base(cc)}/submit`, { method: 'POST', csrf, body });

const putFile = (uploadUrl: string, file: File, onProgress: (part: number) => void): Promise<void> => new Promise<void>((resolve, reject) => {
  const x = new XMLHttpRequest(); // fetch does not report how much of a file was sent
  x.open('PUT', uploadUrl);
  x.setRequestHeader('content-type', file.type);
  x.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(e.loaded / e.total); };
  x.onload = () => (x.status >= 200 && x.status < 300 ? resolve() : reject(new ApplyError(x.status, 'file_not_sent')));
  x.onerror = x.onabort = x.ontimeout = () => reject(new ApplyError(0, 'file_not_sent'));
  x.send(file);
});

/** Sends one promised file: a link for it, the file itself (with its progress), then the server checks that it arrived. */
export async function sendFile(cc: string, csrf: string, submitKey: string, slot: PublicUploadSlot, file: File, onProgress: (part: number) => void): Promise<void> {
  const { documentId, uploadUrl } = await call<{ documentId: string; uploadUrl: string }>(`${base(cc)}/upload`, { method: 'POST', csrf, body: { submitKey, ...slot, contentType: file.type, size: file.size } });
  await putFile(uploadUrl, file, onProgress);
  await call(`${base(cc)}/upload/confirm`, { method: 'POST', csrf, body: { submitKey, documentId } });
}
/** Nothing more to send: the server forgets this browser's application. */
export const finishUploads = (cc: string, csrf: string, submitKey: string): Promise<unknown> => call(`${base(cc)}/upload/confirm`, { method: 'POST', csrf, body: { submitKey, last: true } });

/** `/apply/i#<token>`: the token travels in the body (never the URL); the answer sets the draft cookie and names the country to continue in. */
export const openInvitation = (token: string): Promise<{ countryCode: string; language: 'ar' | 'en'; earlierAnswersExpired: boolean; resumed: boolean }> =>
  call('/api/public/apply/invitation/open', { method: 'POST', body: { token } });

/** `/apply/u#<code>`: the page where a family sends its missing documents. The code goes in the body of every request, never in an address. */
export const openUploadLink = (token: string): Promise<UploadLinkView> => call('/api/public/apply/documents/open', { method: 'POST', body: { token } });
/** `/apply/e#<code>`: the unsubscribe link of an email. Opening it stops nothing. */
export const openStopLink = (token: string): Promise<EmailStopView> => call('/api/public/apply/email/open', { method: 'POST', body: { token } });
export const stopEmails = (token: string): Promise<EmailStopView> => call('/api/public/apply/email/stop', { method: 'POST', body: { token } });
export async function sendMissing(token: string, documentId: string, file: File, onProgress: (part: number) => void): Promise<void> {
  const { uploadUrl } = await call<{ uploadUrl: string }>('/api/public/apply/documents/upload', { method: 'POST', body: { token, documentId, contentType: file.type, size: file.size } });
  await putFile(uploadUrl, file, onProgress);
  await call('/api/public/apply/documents/confirm', { method: 'POST', body: { token, documentId } });
}
