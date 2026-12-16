import { afterEach, describe, expect, it, vi } from 'vitest';
import { api, readCookie, setApiLanguage } from './client';

afterEach(() => vi.unstubAllGlobals());

describe('api client', () => {
  it('sends csrf header + credentials on POST, not on GET', async () => {
    document.cookie = 'bms_csrf=tok123';
    const f = vi.fn(async () => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', f);
    await api('/api/users', { json: { a: 1 } });
    await api('/api/users');
    const [, post] = f.mock.calls[0] as unknown as [string, RequestInit];
    const [, get] = f.mock.calls[1] as unknown as [string, RequestInit];
    expect(new Headers(post.headers).get('x-csrf-token')).toBe('tok123');
    expect(post.credentials).toBe('include');
    expect(new Headers(get.headers).get('x-csrf-token')).toBeNull();
  });

  it('splits cookie on first = only and wraps non-JSON errors', async () => {
    expect(readCookie('a', 'a=x=y==; b=2')).toBe('x=y==');
    vi.stubGlobal('fetch', vi.fn(async () => new Response('<html>bad gateway</html>', { status: 502 })));
    await expect(api('/api/x')).rejects.toMatchObject({ status: 502, body: '<html>bad gateway</html>' });
  });
});

describe('api client language', () => {
  it('sends the UI language as Accept-Language on every request, unless the caller sets one', async () => {
    const f = vi.fn(async () => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', f);
    setApiLanguage('ar');
    await api('/api/a');
    await api('/api/b', { json: { x: 1 } });
    await api('/api/c', { headers: { 'Accept-Language': 'en' } });
    setApiLanguage('en');
    await api('/api/d');
    const lang = (i: number) => new Headers((f.mock.calls[i] as unknown as [string, RequestInit])[1].headers).get('accept-language');
    expect([lang(0), lang(1), lang(2), lang(3)]).toEqual(['ar', 'ar', 'en', 'en']);
  });
});
