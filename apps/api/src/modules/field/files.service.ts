import { ForbiddenException, Inject, Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import type { FileCompleteInput, FilePresignInput } from '@bms/shared';
import { pgCode } from '../../platform/errors';
import { rolesWith } from '../../platform/permission';
import { withTx, type RequestCtx } from '../../platform/tx';
import { type CollectionFileKind } from '../distributions/collection-files';
import { FILE_STORE, PRESIGN_SECONDS, type FileStore } from '../families/file-store';
import { PermissionsService } from '../identity/permissions.service';
import { FieldError } from './field.errors';

/** The role named in a refusal. */
const MANAGER = 'Country Manager';

interface FileRow {
  country_id: string; distribution_id: string; sha256: string; size: number; content_type: string; s3_key: string; uploaded_at: Date | null;
  staff_user_id: string; staff_name: string;
}

/**
 * Signature, stroke and thumbprint files of handovers made on phones (call 8): a file is declared by its handover (kind, SHA-256,
 * size), uploaded straight to S3 with a presigned PUT, and then completed here, where the stored object is checked against the
 * declaration. Files are at most 2 MB, so an upload cut off is sent again from the start: presign again, PUT again, complete.
 * Who may upload: the staff member who made the handover, or a Country Manager of its country (as for the sync queue, call 10).
 */
@Injectable()
export class FilesService {
  constructor(
    @Inject(FILE_STORE) private readonly files: FileStore,
    @Inject(PermissionsService) private readonly perms: PermissionsService,
  ) {}

  /** A five-minute URL to PUT the file to. Only for a file the handover declared, with the declared hash, size and type. */
  async presign(ctx: RequestCtx, input: FilePresignInput): Promise<{ url: string; expiresAt: string }> {
    const f = await this.declared(ctx, input.collectionId, input.kind);
    // An uploaded file is final: handing out another PUT would let stored evidence be replaced unnoticed.
    if (f.uploaded_at !== null) {
      throw new FieldError('file_already_uploaded', `The ${input.kind} file already reached the server, so nothing more needs to be sent for it.`, { kind: input.kind });
    }
    if (f.sha256 !== input.sha256 || f.size !== input.size || f.content_type !== input.contentType) throw this.mismatch(input.kind);
    const url = await this.files.presignPut(f.s3_key, f.content_type, f.size);
    return { url, expiresAt: new Date(Date.now() + PRESIGN_SECONDS * 1000).toISOString() };
  }

  /** Reads the stored object and marks the file uploaded when its SHA-256 and size are the declared ones; otherwise 409 `file_mismatch`. */
  async complete(ctx: RequestCtx, input: FileCompleteInput): Promise<{ ok: true }> {
    const f = await this.declared(ctx, input.collectionId, input.kind);
    // Already accepted (a repeat after a lost answer): success, and the stored object is not read again. The first completion did the check.
    if (f.uploaded_at !== null) return { ok: true };
    const head = await this.files.head(f.s3_key);
    if (!head || (head.contentType !== undefined && head.contentType !== f.content_type)) throw this.mismatch(input.kind);
    try {
      await withTx(ctx, async (tx) => {
        await sql`select app.complete_collection_file(${input.collectionId}::uuid, ${input.kind}, ${head.sha256}, ${head.size}::int)`.execute(tx);
      });
    } catch (e) {
      // The database repeats the check (hash and size) and refuses with BR409; the stored hash differing is a mismatch, not a fault.
      if (pgCode(e) === 'BR409') throw this.mismatch(input.kind);
      throw e;
    }
    return { ok: true };
  }

  /** The declared file of a collection the caller may send for; anything else is `file_not_expected`. */
  private async declared(ctx: RequestCtx, collectionId: string, kind: CollectionFileKind): Promise<FileRow> {
    const f = await withTx(ctx, async (tx) => (await sql<FileRow>`
      select f.country_id, f.distribution_id, f.sha256, f.size, f.content_type, f.s3_key, f.uploaded_at, c.staff_user_id, coalesce(u.name_en, u.email) as staff_name
      from collection_files f join collection_events c on c.id = f.collection_id join users u on u.id = c.staff_user_id
      where f.collection_id = ${collectionId}::uuid and f.kind = ${kind}`.execute(tx)).rows[0]);
    if (!f) {
      throw new FieldError('file_not_expected', 'This file was not declared by the handover it is for, so it was not accepted. Send the handover first, then its files.');
    }
    if (!(await this.perms.can(ctx.userId, f.country_id, 'distributions'))) {
      throw new ForbiddenException({ error: 'permission_denied', message: 'You do not have the distributions permission in this country. Ask a System Admin if you need it.', params: { missingPermission: 'distributions', needsRole: rolesWith('distributions') } });
    }
    if (ctx.userId !== f.staff_user_id && !(await this.perms.can(ctx.userId, f.country_id, 'approve_overrides'))) {
      throw new FieldError('queue_owner_only', `These saved handovers belong to ${f.staff_name}, so only they, or a ${MANAGER} of this country, can send them. Ask ${f.staff_name} to sign in and send, or ask a ${MANAGER}.`, { ownerName: f.staff_name, needsRole: MANAGER });
    }
    return f;
  }

  private mismatch(kind: CollectionFileKind): FieldError {
    return new FieldError('file_mismatch', `The uploaded ${kind} file does not match what the phone declared, so it was not accepted. Send the file again from the phone.`, { kind });
  }
}

