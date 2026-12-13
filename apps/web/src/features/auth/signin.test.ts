import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearAccessToken, getAccessToken } from './cognitoToken';
import { hostedUiAdapter, takeReturnTo } from './signin';

const cfg = { domain: 'auth.example.com', clientId: 'client-1', redirectUri: 'http://localhost/login' };

beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  clearAccessToken();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

describe('hosted UI sign-in', () => {
  it('asks for the Cognito self-service scope and keeps returnTo next to the PKCE verifier', async () => {
    const assign = vi.fn();
    vi.stubGlobal('location', { ...window.location, assign, origin: 'http://localhost', search: '' });
    await hostedUiAdapter(cfg).signIn('/account/two-step');
    const url = new URL(assign.mock.calls[0]![0] as string);
    expect(url.searchParams.get('scope')).toBe('openid email profile aws.cognito.signin.user.admin');
    expect(sessionStorage.getItem('bms.pkce')).toBeTruthy();
    expect(takeReturnTo()).toBe('/account/two-step');
    expect(takeReturnTo()).toBeNull(); // read once
  });

  it('ignores a returnTo that is not a same-site path', async () => {
    vi.stubGlobal('location', { ...window.location, assign: vi.fn(), origin: 'http://localhost', search: '' });
    await hostedUiAdapter(cfg).signIn('//evil.example/x');
    expect(takeReturnTo()).toBeNull();
  });

  it('resume keeps the access token in memory only and returns the id token', async () => {
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    sessionStorage.setItem('bms.pkce', 'verifier');
    setItem.mockClear();
    window.history.replaceState(null, '', '/login?code=abc');
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ id_token: 'ID', access_token: 'ACCESS-SECRET' }), { status: 200 })));
    expect(await hostedUiAdapter(cfg).resume()).toBe('ID');
    expect(getAccessToken()).toBe('ACCESS-SECRET');
    for (const [, value] of setItem.mock.calls) expect(String(value)).not.toContain('ACCESS-SECRET');
    for (let i = 0; i < localStorage.length; i++) expect(localStorage.getItem(localStorage.key(i)!)).not.toContain('ACCESS-SECRET');
    for (let i = 0; i < sessionStorage.length; i++) expect(sessionStorage.getItem(sessionStorage.key(i)!)).not.toContain('ACCESS-SECRET');
  });
});
