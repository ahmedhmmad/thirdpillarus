/**
 * The Cognito access token, held in this module's memory only: never in localStorage or sessionStorage, never sent to
 * our API, never logged. Only the Settings page's Security tab (two-step sign-in and change password)'s "Sign in again to continue" flow asks Cognito for one (a normal
 * sign-in keeps none); the tab drops it when it closes and after a change. A reload drops it too. It is used only to
 * call Cognito's own self-service actions (two-step sign-in, change password) from the browser.
 */
import { useSyncExternalStore } from 'react';

let accessToken: string | null = null;
let obtainedAt = 0;
const listeners = new Set<() => void>();
const changed = (): void => { listeners.forEach((l) => l()); };

export const setAccessToken = (token: string | null): void => { accessToken = token; obtainedAt = token ? Date.now() : 0; changed(); };
export const getAccessToken = (): string | null => accessToken;
export const clearAccessToken = (): void => { accessToken = null; obtainedAt = 0; changed(); };
/** Whether a token is held now; re-renders the caller when it is set or dropped (the token itself never leaves this module). */
export const useHasAccessToken = (): boolean =>
  useSyncExternalStore((l) => { listeners.add(l); return () => { listeners.delete(l); }; }, () => accessToken !== null);
/** True when the token in memory was obtained less than `withinMs` ago (a sign-in just now). */
export const isFreshAccessToken = (withinMs = 5 * 60_000): boolean => accessToken !== null && Date.now() - obtainedAt < withinMs;
