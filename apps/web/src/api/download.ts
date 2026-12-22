import { ApiError, readCookie } from './client';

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
