/**
 * The Cognito access token from the last Hosted UI sign-in, held in this module's memory only: never in localStorage
 * or sessionStorage, never sent to our API, never logged. A reload drops it; the two-step page then asks the person to
 * sign in again. It is used only to call Cognito's own self-service MFA actions from the browser.
 */
let accessToken: string | null = null;

export const setAccessToken = (token: string | null): void => { accessToken = token; };
export const getAccessToken = (): string | null => accessToken;
export const clearAccessToken = (): void => { accessToken = null; };
