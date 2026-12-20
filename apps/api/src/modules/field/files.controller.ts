import { FieldError } from './field.errors';
import { QueueAccess } from '../auth/session.guard';
import { Body, Controller, ForbiddenException, HttpCode, Inject, Post, Req, UseGuards } from '@nestjs/common';
import { FileCompleteSchema, FilePresignSchema, type FileCompleteInput, type FilePresignInput } from '@bms/shared';
import { z } from 'zod';
import { Authenticated } from '../../platform/permission';
import type { RequestCtx } from '../../platform/tx';
import { ZodPipe } from '../../platform/zod.pipe';
import { FieldClientGuard, FieldMode } from './field-client.guard';
import { field } from './field.openapi';
import { FilesService } from './files.service';

/**
 * Uploads of a handover's signature, stroke data and thumbprint photo. Like the sync, these stay open below the minimum app
 * version (`passthrough`), so an old app can empty its queue first.
 */
@Controller('api')
@UseGuards(FieldClientGuard) // every /api/field route
export class FilesController {
  constructor(@Inject(FilesService) private readonly files: FilesService) {}

  @Post('field/files/presign') @Authenticated() @FieldMode('queue') @QueueAccess('receipt')
  @field({
    implemented: true, body: FilePresignSchema, ok: z.object({ url: z.string(), expiresAt: z.string() }), status: 201,
    refusals: {
      403: 'queue_owner_only (the handover was made by someone else), device_not_registered', 409: 'file_not_expected (the handover did not declare this file), file_mismatch (the hash, size or type differs from the declaration), file_already_uploaded (the file is final; nothing more to send)',
    },
  })
  presign(@Body(new ZodPipe(FilePresignSchema)) body: FilePresignInput, @Req() req: { ctx: RequestCtx; queueItems?: string[]; device: { id: string } }): Promise<{ url: string; expiresAt: string }> {
    if (req.queueItems && !req.queueItems.includes(body.collectionId)) throw new ForbiddenException();
    return this.files.presign(req.ctx, req.device.id, body).catch((error: unknown) => {
      if (req.queueItems && error instanceof FieldError && error.code === 'queue_owner_only') throw new ForbiddenException();
      throw error;
    });
  }

  @Post('field/files/complete') @Authenticated() @HttpCode(200) @FieldMode('queue') @QueueAccess('receipt')
  @field({
    implemented: true, body: FileCompleteSchema, refusals: { 403: 'queue_owner_only, device_not_registered', 409: 'file_not_expected, file_mismatch (kind): the stored file is missing or differs from the declaration; send it again from the start' },
  })
  complete(@Body(new ZodPipe(FileCompleteSchema)) body: FileCompleteInput, @Req() req: { ctx: RequestCtx; queueItems?: string[]; device: { id: string } }): Promise<{ ok: true }> {
    if (req.queueItems && !req.queueItems.includes(body.collectionId)) throw new ForbiddenException();
    return this.files.complete(req.ctx, req.device.id, body).catch((error: unknown) => {
      if (req.queueItems && error instanceof FieldError && error.code === 'queue_owner_only') throw new ForbiddenException();
      throw error;
    });
  }
}
