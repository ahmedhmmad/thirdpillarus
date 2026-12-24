import { applyDecorators, ForbiddenException, SetMetadata } from '@nestjs/common';
import { ApiHeader } from '@nestjs/swagger';
import { rolesHolding, type PermissionName } from '@bms/shared';

export const PERMISSION_KEY = 'bms:permission';
export const PUBLIC_KEY = 'bms:public';
export const IDEMPOTENT_KEY = 'bms:idempotent';

export type PermissionMeta = {
  /** The first listed permission (what a single-permission route declares). */
  permission: PermissionName;
  scope: 'country' | 'global';
  /** Holding any one of these is enough. */
  anyOf?: [PermissionName, ...PermissionName[]];
  /** Holding every one of these is required. */
  allOf?: PermissionName[];
  /** Also answers in a locked country, to whoever holds the permission there (unlocking it). */
  whileLocked?: boolean;
};

/** Declares the permission a route needs. Enforced by PermissionGuard. */
export const Permission = (permission: PermissionName, scope: 'country' | 'global', opts: Pick<PermissionMeta, 'whileLocked'> = {}) =>
  SetMetadata(PERMISSION_KEY, { permission, scope, ...opts } satisfies PermissionMeta);

/** The route needs at least one of the permissions (for example a read open to several roles). */
export const AnyPermission = (permissions: [PermissionName, ...PermissionName[]], scope: 'country' | 'global') =>
  SetMetadata(PERMISSION_KEY, { permission: permissions[0], scope, anyOf: permissions } satisfies PermissionMeta);

/** The route needs every one of the permissions. */
export const AllPermissions = (permissions: [PermissionName, ...PermissionName[]], scope: 'country' | 'global') =>
  SetMetadata(PERMISSION_KEY, { permission: permissions[0], scope, allOf: permissions } satisfies PermissionMeta);

/** Route needs no permission (health, auth exchange). */
export const Public = () => SetMetadata(PUBLIC_KEY, true);

export interface IdempotentOptions {
  /**
   * Top-level body fields left out of the stored request hash (e.g. a temporary password), so not even a hash of
   * them is kept. A replay that differs only in these fields counts as the same request.
   */
  secretFields?: string[];
  /** Applied to the response before it is stored for replays, so a secret it carries once (a plaintext token) is never kept. */
  redactResponse?: (body: unknown) => unknown;
}

export const Idempotent = (opts: IdempotentOptions = {}) =>
  applyDecorators(
    SetMetadata(IDEMPOTENT_KEY, opts),
    ApiHeader({ name: 'Idempotency-Key', required: true, description: 'Unique per logical request; replays return the stored response.' }),
  );

export const AUTHENTICATED_KEY = 'bms:authenticated';
/** Route needs a valid session but no specific permission (e.g. logout). */
export const Authenticated = () => SetMetadata(AUTHENTICATED_KEY, true);

/** The roles that bring a permission, as codes; one that no role brings (medical) names System Admin, who gives it. */
export const rolesWith = (p: PermissionName): string => rolesHolding(p).join(', ') || 'system_admin';

/**
 * The 403 for a missing permission. `needsRole` lists the roles that hold it, as role codes the web and the app show in
 * the user's language. A permission no role holds (medical: granted per person) names System Admin, who grants it.
 */
export function permissionDenied(missing: PermissionName, inCountry: boolean): ForbiddenException {
  const needsRole = rolesWith(missing);
  const where = inCountry ? ' in this country' : '';
  return new ForbiddenException({
    error: 'permission_denied',
    message: `You do not have the ${missing} permission${where}. It usually comes with these roles: ${needsRole}. Ask a System Admin if you need it.`,
    missingPermission: missing,
    params: { needsRole, missingPermission: missing },
  });
}

/** For a write opened by another permission on a page read with `beneficiaries`: the caller must hold that one in the country too. */
export function requireBeneficiaries(ctx: { beneficiariesCountryIds?: string[] }, countryId: string): void {
  if (!ctx.beneficiariesCountryIds?.includes(countryId)) throw permissionDenied('beneficiaries', true);
}
