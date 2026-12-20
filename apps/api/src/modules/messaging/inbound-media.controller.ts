import { Controller, Get, Headers, Inject, Param, Req } from '@nestjs/common';
import { sql } from 'kysely';
import { z } from 'zod';
import { Permission } from '../../platform/permission';
import { withTx, type RequestCtx } from '../../platform/tx';
import { ZodPipe } from '../../platform/zod.pipe';
import { FILE_STORE, PRESIGN_SECONDS, type FileStore } from '../families/file-store';
import { PermissionsService } from '../identity/permissions.service';
import { MessagingError } from './messaging.errors';

const EXT: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'application/pdf': 'pdf', 'audio/ogg': 'ogg', 'audio/mpeg': 'mp3' };
const idParam = new ZodPipe(z.string().regex(/^\d{1,18}$/));

/**
 * Opens one attachment of a family reply (Phase 4c, Task 8). The same permission as reading the household thread it shows on; the row must
 * be in the x-country-id country (and RLS agrees). An attachment of a number nobody knows is for System Admins only (as the Messages page).
 */
@Controller('api/inbound-media')
export class InboundMediaController {
  constructor(
    @Inject(FILE_STORE) private readonly files: FileStore,
    @Inject(PermissionsService) private readonly perms: PermissionsService,
  ) {}

  @Get(':id/url')
  @Permission('beneficiaries', 'country')
  async url(@Param('id', idParam) id: string, @Headers('x-country-id') c: string, @Req() req: { ctx: RequestCtx }): Promise<{ url: string; expiresInSeconds: number }> {
    const admin = await this.perms.isSystemAdmin(req.ctx.userId);
    const row = await withTx(req.ctx, async (tx) => {
      type R = { s3_key: string | null; content_type: string };
      const own = (await sql<R>`select s3_key, content_type from inbound_media where id = ${id}::bigint and country_id = ${c.toLowerCase()}::uuid`.execute(tx)).rows[0];
      if (own || !admin) return own;
      return (await sql<R>`select s3_key, content_type from app.unknown_inbound_media(${id}::bigint)`.execute(tx)).rows[0];
    });
    // a refused attachment was never kept: there is nothing to open
    if (!row?.s3_key) throw new MessagingError('inbound_media_not_found', 'This attachment is not kept. Ask the family to send it again in an allowed type (picture, PDF or voice note).');
    return { url: await this.files.presignGet(row.s3_key, `${id}.${EXT[row.content_type] ?? 'bin'}`), expiresInSeconds: PRESIGN_SECONDS };
  }
}
