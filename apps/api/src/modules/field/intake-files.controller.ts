import { Body, Controller, HttpCode, Inject, Post, Req, UseGuards } from '@nestjs/common';
import { IntakeFileCompleteSchema, IntakeFilePresignSchema, type IntakeFileComplete, type IntakeFilePresign } from '@bms/shared';
import { z } from 'zod';
import { Authenticated } from '../../platform/permission';
import type { RequestCtx } from '../../platform/tx';
import { ZodPipe } from '../../platform/zod.pipe';
import { QueueAccess } from '../auth/session.guard';
import { FieldClientGuard, FieldMode } from './field-client.guard';
import { field } from './field.openapi';
import { IntakeFilesService, type IntakeFileScope } from './intake-files.service';

interface FileRequest { ctx: RequestCtx; queueItems?: string[]; lockedCountryIds?: string[]; device: { id: string } }
const scopeOf = (req: FileRequest): IntakeFileScope => ({ items: req.queueItems, locked: req.lockedCountryIds });

/** Uploads of the photos and signatures of a registration. Open below the minimum app version, like the sync, so an old app can empty its queue. */
@Controller('api')
@UseGuards(FieldClientGuard) // every /api/field route
export class IntakeFilesController {
  constructor(@Inject(IntakeFilesService) private readonly files: IntakeFilesService) {}

  @Post('field/intake/files/presign') @Authenticated() @FieldMode('queue') @QueueAccess('receipt')
  @field({
    implemented: true, body: IntakeFilePresignSchema, ok: z.object({ url: z.string(), expiresAt: z.string() }), status: 201,
    refusals: {
      403: 'queue_signin_denied (the sign-in does not cover this registration), device_not_registered',
      409: 'file_not_expected (no registration sent by this person from this phone declared the file), file_mismatch (the hash, size or type differs from the declaration), file_already_uploaded (the file is final; nothing more to send)',
    },
  })
  presign(@Body(new ZodPipe(IntakeFilePresignSchema)) body: IntakeFilePresign, @Req() req: FileRequest): Promise<{ url: string; expiresAt: string }> {
    return this.files.presign(req.ctx, req.device.id, body, scopeOf(req));
  }

  @Post('field/intake/files/complete') @Authenticated() @HttpCode(200) @FieldMode('queue') @QueueAccess('receipt')
  @field({
    implemented: true, body: IntakeFileCompleteSchema, ok: z.object({ ok: z.literal(true) }),
    refusals: { 403: 'queue_signin_denied, device_not_registered', 409: 'file_not_expected, file_mismatch (kind): the stored file is missing or differs from the declaration; send it again from the start' },
  })
  complete(@Body(new ZodPipe(IntakeFileCompleteSchema)) body: IntakeFileComplete, @Req() req: FileRequest): Promise<{ ok: true }> {
    return this.files.complete(req.ctx, req.device.id, body.fileId, scopeOf(req));
  }
}
