import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearAccessToken, getAccessToken } from './cognitoToken';
import { hostedUiAdapter, takeReturnTo, TWO_STEP_PATH } from './signin';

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

async function startSignIn(returnTo?: string): Promise<URL> {
  const assign = vi.fn();
  vi.stubGlobal('location', { ...window.location, assign, origin: 'http://localhost', search: '' });
  await hostedUiAdapter(cfg).signIn(returnTo);
  vi.unstubAllGlobals();
  return new URL(assign.mock.calls[0]![0] as string);
}

function tokenEndpoint() {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ id_token: 'ID', access_token: 'ACCESS-SECRET' }), { status: 200 })));
}

describe('hosted UI sign-in', () => {
  it('a normal sign-in asks only for openid email profile', async () => {
    const url = await startSignIn();
    expect(url.searchParams.get('scope')).toBe('openid email profile');
    expect(sessionStorage.getItem('bms.pkce')).toBeTruthy();
  });

  it('a normal sign-in keeps no access token', async () => {
    await startSignIn('/users');
    window.history.replaceState(null, '', '/login?code=abc');
    tokenEndpoint();
    expect(await hostedUiAdapter(cfg).resume()).toBe('ID');
    expect(getAccessToken()).toBeNull();
    expect(takeReturnTo()).toBe('/users');
  });

  it('signing in again for the two-step page asks for the Cognito self-service scope and keeps returnTo', async () => {
    const url = await startSignIn(TWO_STEP_PATH);
    expect(url.searchParams.get('scope')).toBe('openid email profile aws.cognito.signin.user.admin');
    expect(takeReturnTo()).toBe('/account/two-step');
    expect(takeReturnTo()).toBeNull(); // read once
  });

  it('ignores a returnTo that is not a same-site path', async () => {
    const url = await startSignIn('//evil.example/x');
    expect(url.searchParams.get('scope')).toBe('openid email profile');
    expect(takeReturnTo()).toBeNull();
  });

  it('the two-step sign-in keeps the access token in memory only and returns the id token', async () => {
    await startSignIn(TWO_STEP_PATH);
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    window.history.replaceState(null, '', '/login?code=abc');
    tokenEndpoint();
    expect(await hostedUiAdapter(cfg).resume()).toBe('ID');
    expect(getAccessToken()).toBe('ACCESS-SECRET');
    expect(takeReturnTo()).toBe(TWO_STEP_PATH);
    for (const [, value] of setItem.mock.calls) expect(String(value)).not.toContain('ACCESS-SECRET');
    for (let i = 0; i < localStorage.length; i++) expect(localStorage.getItem(localStorage.key(i)!)).not.toContain('ACCESS-SECRET');
    for (let i = 0; i < sessionStorage.length; i++) expect(sessionStorage.getItem(sessionStorage.key(i)!)).not.toContain('ACCESS-SECRET');
  });
});
