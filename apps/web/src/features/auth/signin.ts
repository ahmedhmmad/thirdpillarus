/**
 * Sign-in adapter. The screens only know this interface; Task 14 wires the real Cognito pool/domain
 * through the VITE_COGNITO_* variables. Tests (and local dev) can replace it via setSignInAdapter().
 */
export interface SignInAdapter {
  /** Starts sign-in. Resolves with an id token, or null when the browser is being redirected away. */
  signIn(): Promise<string | null>;
  /** Completes a redirect-based sign-in on return (/login?code=...). Null when there is nothing to complete. */
  resume(): Promise<string | null>;
}

const VERIFIER_KEY = 'bms.pkce';
const b64url = (buf: ArrayBuffer): string =>
  btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

export interface HostedUiConfig { domain: string; clientId: string; redirectUri: string }

/** Cognito Hosted UI, authorization-code flow with PKCE (no client secret in the browser). */
export function hostedUiAdapter(cfg: HostedUiConfig): SignInAdapter {
  return {
    async signIn() {
      const verifier = b64url(crypto.getRandomValues(new Uint8Array(32)).buffer);
      const challenge = b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
      sessionStorage.setItem(VERIFIER_KEY, verifier);
      const q = new URLSearchParams({
        response_type: 'code', client_id: cfg.clientId, redirect_uri: cfg.redirectUri, scope: 'openid email profile',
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
      return ((await res.json()) as { id_token?: string }).id_token ?? null;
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
