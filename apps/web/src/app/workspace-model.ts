import type { Me } from '../features/auth/me';

/** The active country workspace: one of the user's own country ids, or 'all' (HQ view, two or more countries). */
export type WorkspaceValue = string | 'all';

/** The localStorage key holding a user's workspace (the country id or 'all', nothing else). */
export const workspaceKey = (userId: string): string => `bms.workspace.${userId}`;

/** "All countries" is offered only to users who hold two or more countries. */
export const canPickAll = (me: Me): boolean => me.countries.length > 1;

const holds = (me: Me, id: string | null): id is string => Boolean(id) && me.countries.some((c) => c.countryId === id);

/**
 * The workspace to use. A linked `?country=` the user holds wins; then a stored id the user holds, or a stored 'all'
 * when the user may pick it; otherwise "All countries" (the HQ default) for a user with two or more countries, else
 * their one country. A country the user does not hold is never returned.
 */
export function resolveWorkspace(me: Me, stored: string | null, linked: string | null): WorkspaceValue {
  if (holds(me, linked)) return linked;
  if (holds(me, stored)) return stored;
  if (canPickAll(me)) return 'all';
  return me.countries[0]?.countryId ?? 'all';
}

export type ScreenCountry<T> = { kind: 'ok'; country: T } | { kind: 'pick' } | { kind: 'forbidden' };

/** What a country-scoped screen does under the workspace: work in the country, ask for one, or say it is not allowed. */
export function screenCountry<T extends { countryId: string }>(ws: WorkspaceValue, allowed: T[]): ScreenCountry<T> {
  if (ws === 'all') return allowed.length > 0 ? { kind: 'pick' } : { kind: 'forbidden' };
  const country = allowed.find((c) => c.countryId === ws);
  return country ? { kind: 'ok', country } : { kind: 'forbidden' };
}

/**
 * Where a Rates or Zakat settings scope select starts (ruling A). The scope describes the data being saved, and
 * 'global' is a real scope: it starts at the workspace country only for a user with two or more countries who holds
 * the permission there; otherwise it keeps today's 'global'.
 */
export function initialScope(me: Me | undefined, ws: WorkspaceValue, allowed: Array<{ countryId: string }>): string {
  if (!me || !canPickAll(me) || ws === 'all') return 'global';
  return allowed.some((c) => c.countryId === ws) ? ws : 'global';
}
