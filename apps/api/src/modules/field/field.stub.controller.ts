import { Controller, Get, Post } from '@nestjs/common';
import {
  ChangesSchema, DeviceActionSchema, DeviceRegisterSchema, FieldConfigSchema, FieldDistributionHeaderSchema, FileCompleteSchema, FilePresignSchema, PackageChunkSchema,
  PackageManifestSchema, SyncBatchSchema, SyncResultSchema,
} from '@bms/shared';
import { z } from 'zod';
import { Authenticated, Permission } from '../../platform/permission';
import { field, notImplemented } from './field.openapi';

/**
 * TEMPORARY (Phase 3c Task 1): every route of Tasks 2 to 7, answering 501, so the OpenAPI document and the web types exist
 * before the implementations. Each task removes the routes it implements. Refusals listed here are the codes in
 * field.errors.ts (and the 3b ones the field routes reuse).
 */

const guardRefusals = {
  403: 'device_not_registered, device_revoked (the state of the X-Device-Id phone)',
  410: 'device_wipe',
  426: 'app_update_required',
};

@Controller('api')
export class FieldStubController {
  // ---- Task 2: devices
  @Post('field/devices') @Authenticated()
  @field({ body: DeviceRegisterSchema, refusals: { 409: 'device_other_user', 426: 'app_update_required' } })
  registerDevice() { return notImplemented(); }
  @Post('field/devices/wiped') @Authenticated()
  @field({ body: z.object({}), refusals: guardRefusals })
  deviceWiped() { return notImplemented(); }
  @Get('users/:id/devices') @Permission('users', 'global')
  @field({ refusals: { 403: 'permission_denied, or needsRole country_manager for a user outside your countries' } })
  listDevices() { return notImplemented(); }
  @Post('devices/:id/revoke') @Permission('users', 'global')
  @field({ body: DeviceActionSchema, refusals: { 403: 'permission_denied, or needsRole country_manager for a user outside your countries' } })
  revokeDevice() { return notImplemented(); }
  @Post('devices/:id/wipe') @Permission('users', 'global')
  @field({ body: DeviceActionSchema, refusals: { 403: 'permission_denied, or needsRole country_manager for a user outside your countries' } })
  wipeDevice() { return notImplemented(); }

  // ---- Task 4: the offline package
  @Get('field/distributions') @Permission('distributions', 'country')
  @field({ ok: z.object({ items: z.array(FieldDistributionHeaderSchema) }), refusals: guardRefusals })
  fieldDistributions() { return notImplemented(); }
  @Post('field/distributions/:id/package') @Permission('distributions', 'country')
  @field({ ok: PackageManifestSchema, status: 201, refusals: { ...guardRefusals, 409: 'distribution_not_downloadable, package_not_ready' } })
  createPackage() { return notImplemented(); }
  @Get('field/packages/:packageId/chunks/:index') @Permission('distributions', 'country')
  @field({ ok: PackageChunkSchema, refusals: { ...guardRefusals, 409: 'package_not_ready, package_expired' } })
  packageChunk() { return notImplemented(); }
  @Post('field/packages/:packageId/complete') @Permission('distributions', 'country')
  @field({ body: z.object({}), refusals: guardRefusals })
  completePackage() { return notImplemented(); }

  // ---- Task 5: changes and config
  @Get('field/distributions/:id/changes') @Permission('distributions', 'country')
  @field({ ok: ChangesSchema, refusals: guardRefusals })
  changes() { return notImplemented(); }
  @Get('field/config') @Authenticated()
  @field({ ok: FieldConfigSchema, refusals: guardRefusals })
  fieldConfig() { return notImplemented(); }

  // ---- Task 6: sync (a revoked, wiping or outdated phone still reaches it)
  @Post('field/sync') @Authenticated()
  @field({ body: SyncBatchSchema, ok: SyncResultSchema, status: 201, refusals: { 403: 'device_not_registered, queue_owner_only (per item, in the result)' } })
  sync() { return notImplemented(); }

  // ---- Task 7: signature and photo uploads
  @Post('field/files/presign') @Authenticated()
  @field({ body: FilePresignSchema, ok: z.object({ url: z.string(), expiresAt: z.string() }), status: 201, refusals: { 409: 'file_not_expected' } })
  presignFile() { return notImplemented(); }
  @Post('field/files/complete') @Authenticated()
  @field({ body: FileCompleteSchema, refusals: { 409: 'file_mismatch' } })
  completeFile() { return notImplemented(); }
}
