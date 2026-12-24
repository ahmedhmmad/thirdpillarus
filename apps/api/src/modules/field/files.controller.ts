import { FieldError, queueSigninDenied } from './field.errors';
import { QueueAccess } from '../auth/session.guard';
import { Body, Controller, HttpCode, Inject, Post, Req, UseGuards } from '@nestjs/common';
import { FileCompleteSchema, FilePresignSchema, type FileCompleteInput, type FilePresignInput } from '@bms/shared';
import { z } from 'zod';
import { Authenticated } from '../../platform/permission';
import type { RequestCtx } from '../../platform/tx';
import { ZodPipe } from '../../platform/zod.pipe';
import { FieldClientGuard, FieldMode } from './field-client.guard';
import { field } from './field.openapi';
import { FilesService } from './files.service';

interface FileRequest { ctx: RequestCtx; queueItems?: string[]; lockedCountryIds?: string[]; device: { id: string } }

/**
 * Uploads of the files taken at a handover (signature, strokes, thumbprint, family photo, document). Like the sync, these stay open below the minimum app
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
      403: 'queue_owner_only (someone else recorded the handover, and this phone is not the hub that sent it), queue_signin_denied, device_not_registered', 409: 'file_not_expected (the handover did not declare this file), file_mismatch (the hash, size or type differs from the declaration), file_already_uploaded (the file is final; nothing more to send)',
    },
  })
  presign(@Body(new ZodPipe(FilePresignSchema)) body: FilePresignInput, @Req() req: FileRequest): Promise<{ url: string; expiresAt: string }> {
    return this.scoped(req, body.collectionId, (ownOnly) => this.files.presign(req.ctx, req.device.id, body, ownOnly, req.lockedCountryIds));
  }

  @Post('field/files/complete') @Authenticated() @HttpCode(200) @FieldMode('queue') @QueueAccess('receipt')
  @field({
    implemented: true, body: FileCompleteSchema, refusals: { 403: 'queue_owner_only, queue_signin_denied, device_not_registered', 409: 'file_not_expected, file_mismatch (kind): the stored file is missing or differs from the declaration; send it again from the start' },
  })
  complete(@Body(new ZodPipe(FileCompleteSchema)) body: FileCompleteInput, @Req() req: FileRequest): Promise<{ ok: true }> {
    return this.scoped(req, body.collectionId, (ownOnly) => this.files.complete(req.ctx, req.device.id, body, ownOnly, req.lockedCountryIds));
  }

  /** A queue-only sign-in sends the files of its own listed handovers only, and learns nothing about who made another one. */
  private async scoped<T>(req: FileRequest, collectionId: string, send: (ownOnly: boolean) => Promise<T>): Promise<T> {
    if (!req.queueItems) return send(false);
    if (!req.queueItems.includes(collectionId)) throw queueSigninDenied();
    try {
      return await send(true);
    } catch (e) {
      if (e instanceof FieldError && e.code === 'queue_owner_only') throw queueSigninDenied();
      throw e;
    }
  }
}
