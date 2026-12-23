import { api, ApiError, readCookie } from './client';

/** GETs a file the API sends as an attachment and saves it under `name`. Throws ApiError with the server's reason when it refuses. */
export async function downloadFile(path: string, opts: { countryId: string; lang: 'en' | 'ar'; name: string }): Promise<void> {
  const res = await fetch(path, {
    credentials: 'include',
    headers: { 'x-country-id': opts.countryId, 'Accept-Language': opts.lang, 'x-csrf-token': decodeURIComponent(readCookie('bms_csrf') ?? '') },
  });
  if (!res.ok) throw new ApiError(res.status, await res.json().catch(() => undefined));
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement('a');
  a.href = url;
  a.download = opts.name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

/** Asks for the short-lived link to a private file and opens it in a new tab. The API records each request as an opening, so call it only on a click. */
export async function openFile(path: string, countryId: string): Promise<void> {
  const r = await api<{ url: string }>(path, { headers: { 'x-country-id': countryId }, cache: 'no-store' });
  window.open(r.url, '_blank', 'noopener,noreferrer');
}
