import { useSyncExternalStore } from 'react';
import type { Query } from '@tanstack/react-query';
import { ApiError } from './client';

/**
 * The last request refused because a country is locked (423 country_locked). Any screen that calls the API with a header country
 * can meet it, and each screen words its own failures, so the shell shows this one answer above every screen: why (the country is
 * locked), who can unlock it (a System Admin) and what to do meanwhile.
 */
let current: ApiError | null = null;
/** The query that was refused (null for a mutation): the notice is stale once its queryKey[0] loads again. */
let failing: { hash: string; root: unknown } | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export const isCountryLocked = (e: unknown): e is ApiError =>
  e instanceof ApiError && e.status === 423 && !!e.body && typeof e.body === 'object' && (e.body as { error?: unknown }).error === 'country_locked';

/** For the query and mutation caches' onError; a query passes itself so a later success of the same query family can clear the notice. */
export function reportRefusal(e: unknown, query?: Query): void {
  if (!isCountryLocked(e)) return;
  current = e;
  failing = query ? { hash: query.queryHash, root: query.queryKey[0] } : null;
  emit();
}
export function clearLocked(): void {
  failing = null;
  if (current) { current = null; emit(); }
}
/**
 * For the query cache's onSuccess: the refused query, or one of its family (the same queryKey[0], e.g. the dashboard under
 * another country choice), has now loaded, so the notice is stale. Not any success: the notification bell polls.
 */
export function noteQuerySuccess(query: Query): void {
  if (failing && (query.queryHash === failing.hash || query.queryKey[0] === failing.root)) clearLocked();
}
export function useLockedRefusal(): ApiError | null {
  return useSyncExternalStore((l) => { listeners.add(l); return () => { listeners.delete(l); }; }, () => current, () => null);
}
