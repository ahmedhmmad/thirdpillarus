import { ForbiddenException } from '@nestjs/common';
import type { Kysely } from 'kysely';
import type { DB } from '../../platform/db';
import type { RequestCtx } from '../../platform/tx';
import { PermissionsService } from '../identity/permissions.service';

/** `messaging_settings` is System Admin only; RLS lets any API session write the global messaging tables, so every service method checks it here. */
export async function requireMessagingSettings(db: Kysely<DB>, actor: RequestCtx): Promise<void> {
  const held = await new PermissionsService(db).countriesWith(actor.userId, 'messaging_settings');
  if (!held.some((c) => actor.countryIds.includes(c))) {
    throw new ForbiddenException({
      error: 'permission_denied',
      message: 'You do not have the messaging_settings permission in this country. Ask a Country Manager or System Admin to grant it.',
      missingPermission: 'messaging_settings',
    });
  }
}
