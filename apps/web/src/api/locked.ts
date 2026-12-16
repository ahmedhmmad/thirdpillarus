import { useSyncExternalStore } from 'react';
import { ApiError } from './client';

/**
 * The last request refused because a country is locked (423 country_locked). Any screen that calls the API with a header country
 * can meet it, and each screen words its own failures, so the shell shows this one answer above every screen: why (the country is
 * locked), who can unlock it (a System Admin) and what to do meanwhile.
 */
let current: ApiError | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export const isCountryLocked = (e: unknown): e is ApiError =>
  e instanceof ApiError && e.status === 423 && !!e.body && typeof e.body === 'object' && (e.body as { error?: unknown }).error === 'country_locked';

/** For the query and mutation caches' onError. */
export function reportRefusal(e: unknown): void {
  if (isCountryLocked(e)) { current = e; emit(); }
}
export function clearLocked(): void {
  if (current) { current = null; emit(); }
}
export function useLockedRefusal(): ApiError | null {
  return useSyncExternalStore((l) => { listeners.add(l); return () => { listeners.delete(l); }; }, () => current, () => null);
}
