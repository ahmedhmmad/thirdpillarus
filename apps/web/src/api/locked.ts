import { useSyncExternalStore } from 'react';
import type { Query } from '@tanstack/react-query';
import type { TFunction } from 'i18next';
import { ApiError } from './client';
import { apiErrorText } from './error-text';

/**
 * The last request refused because a country is locked (423 country_locked). Any screen that calls the API with a header country
 * can meet it, and each screen words its own failures, so the shell shows this one answer above every screen: why (the country is
 * locked), who can unlock it (a System Admin) and what to do meanwhile.
 */
let current: ApiError | null = null;
/** The query that was refused (null for a mutation): the notice is stale once that same query (same hash) loads again. */
let failing: { hash: string } | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export const isCountryLocked = (e: unknown): e is ApiError =>
  e instanceof ApiError && e.status === 423 && !!e.body && typeof e.body === 'object' && (e.body as { error?: unknown }).error === 'country_locked';

/** For the query and mutation caches' onError; a query passes itself so a later success of the same query family can clear the notice. */
export function reportRefusal(e: unknown, query?: Query): void {
  if (!isCountryLocked(e)) return;
  current = e;
  failing = query ? { hash: query.queryHash } : null;
  emit();
}
export function clearLocked(): void {
  failing = null;
  if (current) { current = null; emit(); }
}
/**
 * For the query cache's onSuccess: the refused query itself (same hash) has now loaded, so the notice is stale. Not a sibling's
 * success (a screen's other queries share a key root, and the refused block would be left blank), nor any success: the bell polls.
 * A country or route change clears it separately (workspace.tsx, Shell.tsx).
 */
export function noteQuerySuccess(query: Query): void {
  if (failing && query.queryHash === failing.hash) clearLocked();
}
export function useLockedRefusal(): ApiError | null {
  return useSyncExternalStore((l) => { listeners.add(l); return () => { listeners.delete(l); }; }, () => current, () => null);
}

/**
 * What a screen shows for a failure it caught itself: its own text, or null when the country is locked, because the shell notice
 * is the one place that says so (the failure is handed to the shell here, as it did not go through a query or mutation).
 */
export function errorText(e: unknown, t: TFunction, extra: Record<string, string> = {}): string | null {
  if (isCountryLocked(e)) { reportRefusal(e); return null; }
  return apiErrorText(e, t, extra);
}
