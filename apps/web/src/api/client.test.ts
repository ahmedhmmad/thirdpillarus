import { afterEach, describe, expect, it, vi } from 'vitest';
import { api } from './client';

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
});
