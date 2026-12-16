import type { Me } from '../auth/me';

/** One phone of a user (GET /api/users/:id/devices). */
export interface DeviceRow {
  id: string; userId: string; platform: 'android' | 'ios'; model: string; osVersion: string; appVersion: string;
  registeredAt: string; lastSeenAt: string; revokedAt: string | null; revokeReason: string | null;
  wipeRequestedAt: string | null; wipeReason: string | null; wipedAt: string | null;
}

export type DeviceState = 'active' | 'revoked' | 'wipeOrdered' | 'wiped';

/** The furthest step reached: Wiped, then Wipe ordered, then Revoked, otherwise Active. */
export function deviceState(d: Pick<DeviceRow, 'revokedAt' | 'wipeRequestedAt' | 'wipedAt'>): DeviceState {
  if (d.wipedAt) return 'wiped';
  if (d.wipeRequestedAt) return 'wipeOrdered';
  if (d.revokedAt) return 'revoked';
  return 'active';
}

/** Revoking is only offered while the phone is active; a wipe until one is ordered. */
export const canRevoke = (s: DeviceState): boolean => s === 'active';
export const canOrderWipe = (s: DeviceState): boolean => s === 'active' || s === 'revoked';

/**
 * Who sees the Devices tab: a System Admin, or anyone holding `users` (a Country Manager). The API decides which users'
 * phones they may manage and refuses the rest with `device_scope`, which the tab words.
 */
export function canSeeDevices(me: Me | undefined): boolean {
  return Boolean(me && (me.isSystemAdmin || me.countries.some((c) => c.permissions.includes('users'))));
}
