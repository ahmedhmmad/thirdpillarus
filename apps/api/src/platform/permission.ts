import { applyDecorators, SetMetadata } from '@nestjs/common';
import { ApiHeader } from '@nestjs/swagger';
import type { PermissionName } from '@bms/shared';

export const PERMISSION_KEY = 'bms:permission';
export const PUBLIC_KEY = 'bms:public';
export const IDEMPOTENT_KEY = 'bms:idempotent';

/** Declares the permission a route needs. Metadata only here; enforcement lands with the auth tasks. */
export const Permission = (permission: PermissionName, scope: 'country' | 'global') =>
  SetMetadata(PERMISSION_KEY, { permission, scope });

/** Route needs no permission (health, auth exchange). */
export const Public = () => SetMetadata(PUBLIC_KEY, true);

export const Idempotent = () =>
  applyDecorators(
    SetMetadata(IDEMPOTENT_KEY, true),
    ApiHeader({ name: 'Idempotency-Key', required: true, description: 'Unique per logical request; replays return the stored response.' }),
  );
