const SAFE = new Set(['GET', 'HEAD', 'OPTIONS']);

export function readCookie(name: string, cookie = document.cookie): string | undefined {
  return cookie
    .split('; ')
    .map((c) => c.split('='))
    .find(([k]) => k === name)?.[1];
}

export class ApiError extends Error {
  constructor(readonly status: number, readonly body: unknown) {
    super(`API ${status}`);
  }
}

/** Fetch wrapper: always sends cookies; adds x-csrf-token (from bms_csrf) on state-changing requests. */
export async function api<T>(path: string, init: RequestInit & { json?: unknown } = {}): Promise<T> {
  const method = (init.method ?? (init.json !== undefined ? 'POST' : 'GET')).toUpperCase();
  const headers = new Headers(init.headers);
  if (!SAFE.has(method)) {
    const token = readCookie('bms_csrf');
    if (token) headers.set('x-csrf-token', decodeURIComponent(token));
  }
  if (init.json !== undefined) headers.set('content-type', 'application/json');
  const res = await fetch(path, {
    ...init,
    method,
    headers,
    credentials: 'include',
    body: init.json !== undefined ? JSON.stringify(init.json) : init.body,
  });
  const text = await res.text();
  const body = text ? JSON.parse(text) : undefined;
  if (!res.ok) throw new ApiError(res.status, body);
  return body as T;
}
