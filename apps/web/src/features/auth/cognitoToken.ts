/**
 * The Cognito access token, held in this module's memory only: never in localStorage or sessionStorage, never sent to
 * our API, never logged. Only the two-step page's "Sign in again to continue" flow asks Cognito for one (a normal
 * sign-in keeps none); the page drops it when it closes and after a change. A reload drops it too. It is used only to
 * call Cognito's own self-service MFA actions from the browser.
 */
let accessToken: string | null = null;
let obtainedAt = 0;

export const setAccessToken = (token: string | null): void => { accessToken = token; obtainedAt = token ? Date.now() : 0; };
export const getAccessToken = (): string | null => accessToken;
export const clearAccessToken = (): void => { accessToken = null; obtainedAt = 0; };
/** True when the token in memory was obtained less than `withinMs` ago (a sign-in just now). */
export const isFreshAccessToken = (withinMs = 5 * 60_000): boolean => accessToken !== null && Date.now() - obtainedAt < withinMs;
