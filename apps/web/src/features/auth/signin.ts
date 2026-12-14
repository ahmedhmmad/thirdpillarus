/**
 * Sign-in adapter. The screens only know this interface; Task 14 wires the real Cognito pool/domain
 * through the VITE_COGNITO_* variables. Tests (and local dev) can replace it via setSignInAdapter().
 */
import { setAccessToken } from './cognitoToken';

export interface SignInAdapter {
  /**
   * Starts sign-in. Resolves with an id token, or null when the browser is being redirected away.
   * `returnTo` (a same-site path) is where the login page sends the person once signed in.
   */
  signIn(returnTo?: string): Promise<string | null>;
  /** Completes a redirect-based sign-in on return (/login?code=...). Null when there is nothing to complete. */
  resume(): Promise<string | null>;
  /**
   * Ends the identity provider's own session (the Hosted UI cookie), so the next sign-in asks for credentials again.
   * Returns true when the browser is being redirected away; adapters without such a session omit it.
   */
  signOut?(): boolean;
}

const VERIFIER_KEY = 'bms.pkce';
/** A path, not a secret: kept next to the PKCE verifier so it survives the Hosted UI redirect. */
const RETURN_KEY = 'bms.returnTo';
const isLocalPath = (p: string | null | undefined): p is string =>
  Boolean(p && p.startsWith('/') && !p.startsWith('//') && !p.startsWith('/\\'));

/** The path to go back to after sign-in, read once. Null when none was stored or it is not a same-site path. */
export function takeReturnTo(): string | null {
  const p = sessionStorage.getItem(RETURN_KEY);
  sessionStorage.removeItem(RETURN_KEY);
  return isLocalPath(p) ? p : null;
}

/** The old two-step page; it redirects to the Security tab, and a sign-in that still names it gets the same scope. */
export const TWO_STEP_PATH = '/account/two-step';
/** The Settings Security tab: the only place that signs in with the Cognito self-service scope. */
export const SECURITY_PATH = '/settings?tab=security';
/** A normal sign-in: identity only, and no access token is kept. */
export const SCOPES = 'openid email profile';
/**
 * Only the Security tab's "Sign in again" asks for aws.cognito.signin.user.admin, which lets the browser
 * manage the person's own two-step sign-in and password with Cognito. That token is held in memory for that tab only.
 */
export const TWO_STEP_SCOPES = `${SCOPES} aws.cognito.signin.user.admin`;
const forTwoStep = (returnTo: string | null | undefined): boolean => returnTo === SECURITY_PATH || returnTo === TWO_STEP_PATH;
const b64url = (buf: ArrayBuffer): string =>
  btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

export interface HostedUiConfig { domain: string; clientId: string; redirectUri: string }

/** Cognito Hosted UI, authorization-code flow with PKCE (no client secret in the browser). */
export function hostedUiAdapter(cfg: HostedUiConfig): SignInAdapter {
  return {
    async signIn(returnTo) {
      const verifier = b64url(crypto.getRandomValues(new Uint8Array(32)).buffer);
      const challenge = b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
      sessionStorage.setItem(VERIFIER_KEY, verifier);
      if (isLocalPath(returnTo)) sessionStorage.setItem(RETURN_KEY, returnTo);
      else sessionStorage.removeItem(RETURN_KEY);
      const q = new URLSearchParams({
        response_type: 'code', client_id: cfg.clientId, redirect_uri: cfg.redirectUri, scope: forTwoStep(returnTo) ? TWO_STEP_SCOPES : SCOPES,
        code_challenge_method: 'S256', code_challenge: challenge,
      });
      window.location.assign(`https://${cfg.domain}/oauth2/authorize?${q}`);
      return null;
    },
    async resume() {
      const code = new URLSearchParams(window.location.search).get('code');
      const verifier = sessionStorage.getItem(VERIFIER_KEY);
      if (!code || !verifier) return null;
      sessionStorage.removeItem(VERIFIER_KEY);
      const res = await fetch(`https://${cfg.domain}/oauth2/token`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'authorization_code', client_id: cfg.clientId, redirect_uri: cfg.redirectUri, code, code_verifier: verifier,
        }),
      });
      if (!res.ok) throw new Error(`token endpoint ${res.status}`);
      const tokens = (await res.json()) as { id_token?: string; access_token?: string };
      // Keep the access token (memory only, cognitoToken.ts) only for the Security tab's own sign-in. returnTo is
      // peeked here, not taken: the login page reads it once after the exchange.
      setAccessToken(forTwoStep(sessionStorage.getItem(RETURN_KEY)) ? tokens.access_token ?? null : null);
      return tokens.id_token ?? null;
    },
    signOut() {
      // The Hosted UI remembers the person in its own cookie; without this, "Sign in" after "Sign out" goes straight
      // back in. logout_uri must be one of the app client's logout URLs (identity-stack: https://<appDomain>/login).
      const q = new URLSearchParams({ client_id: cfg.clientId, logout_uri: cfg.redirectUri });
      window.location.assign(`https://${cfg.domain}/logout?${q}`);
      return true;
    },
  };
}

export class NotConfiguredError extends Error {}

let current: SignInAdapter | undefined;
export const setSignInAdapter = (a: SignInAdapter | undefined): void => { current = a; };

export function getSignInAdapter(): SignInAdapter {
  if (current) return current;
  // E2E builds only: VITE_E2E is replaced at build time, so this block is removed from release bundles
  // (CI runs check:dist to prove it).
  if (import.meta.env.VITE_E2E) {
    const injected = (window as unknown as { __bmsSignIn?: SignInAdapter }).__bmsSignIn;
    if (injected) return injected;
  }
  const env = import.meta.env as Record<string, string | undefined>;
  const domain = env.VITE_COGNITO_DOMAIN;
  const clientId = env.VITE_COGNITO_CLIENT_ID;
  if (!domain || !clientId) {
    return { signIn: () => Promise.reject(new NotConfiguredError()), resume: () => Promise.resolve(null) };
  }
  return hostedUiAdapter({ domain, clientId, redirectUri: `${window.location.origin}/login` });
}
