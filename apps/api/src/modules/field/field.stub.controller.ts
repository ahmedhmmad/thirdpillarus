import { Controller, Get, Post, UseGuards } from '@nestjs/common';
import {
  ChangesSchema, FieldConfigSchema, FileCompleteSchema, FilePresignSchema, SyncBatchSchema, SyncResultSchema,
} from '@bms/shared';
import { z } from 'zod';
import { Authenticated, Permission } from '../../platform/permission';
import { FieldClientGuard, FieldMode } from './field-client.guard';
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
@UseGuards(FieldClientGuard) // every /api/field route
export class FieldStubController {
  // ---- Task 5: changes and config
  @Get('field/distributions/:id/changes') @Permission('distributions', 'country')
  @field({ ok: ChangesSchema, refusals: guardRefusals })
  changes() { return notImplemented(); }
  @Get('field/config') @Authenticated()
  @field({ ok: FieldConfigSchema, refusals: guardRefusals })
  fieldConfig() { return notImplemented(); }

  // ---- Task 6: sync (a revoked, wiping or outdated phone still reaches it)
  @Post('field/sync') @Authenticated() @FieldMode('passthrough')
  @field({ body: SyncBatchSchema, ok: SyncResultSchema, status: 201, refusals: { 403: 'device_not_registered, queue_owner_only (per item, in the result)' } })
  sync() { return notImplemented(); }

  // ---- Task 7: signature and photo uploads
  @Post('field/files/presign') @Authenticated() @FieldMode('passthrough')
  @field({ body: FilePresignSchema, ok: z.object({ url: z.string(), expiresAt: z.string() }), status: 201, refusals: { 409: 'file_not_expected' } })
  presignFile() { return notImplemented(); }
  @Post('field/files/complete') @Authenticated() @FieldMode('passthrough')
  @field({ body: FileCompleteSchema, refusals: { 409: 'file_mismatch' } })
  completeFile() { return notImplemented(); }
}
