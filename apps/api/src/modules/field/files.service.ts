import { ForbiddenException, Inject, Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import type { FileCompleteInput, FilePresignInput } from '@bms/shared';
import { pgCode } from '../../platform/errors';
import { rolesWith } from '../../platform/permission';
import { withTx, type RequestCtx } from '../../platform/tx';
import { type CollectionFileKind } from '../distributions/collection-files';
import { FILE_STORE, PRESIGN_SECONDS, type FileStore } from '../families/file-store';
import { PermissionsService } from '../identity/permissions.service';
import { FieldError, queueSigninDenied } from './field.errors';

/** The role named in a refusal. */
const MANAGER = 'Country Manager';

interface FileRow {
  country_id: string; distribution_id: string; sha256: string; size: number; content_type: string; s3_key: string; uploaded_at: Date | null;
  device_id: string | null; staff_user_id: string; staff_name: string;
  /** The caller's phone is the hub that sent this handover for the phone that recorded it. */
  relayed: boolean;
  /** A photo or document of a family whose data was deleted since: it is not wanted any more. */
  erased: boolean;
}

/**
 * The files of handovers made on phones (call 8): a file is declared by its handover (kind, SHA-256,
 * size), uploaded straight to S3 with a presigned PUT, and then completed here, where the stored object is checked against the
 * declaration. Files are at most 2 MB, so an upload cut off is sent again from the start: presign again, PUT again, complete.
 * Who may upload: the recording staff member on the originating phone, or the owner of the hub phone that relayed the handover, on it.
 */
@Injectable()
export class FilesService {
  constructor(
    @Inject(FILE_STORE) private readonly files: FileStore,
    @Inject(PermissionsService) private readonly perms: PermissionsService,
  ) {}

  /** A five-minute URL to PUT the file to. Only for a file the handover declared, with the declared hash, size and type. */
  async presign(sender: RequestCtx, deviceId: string, input: FilePresignInput, ownOnly = false, locked?: string[]): Promise<{ url: string; expiresAt: string }> {
    const ctx = await this.reach(sender, deviceId, input.collectionId, locked);
    const f = await this.declared(ctx, deviceId, input, ownOnly);
    // An uploaded file is final: handing out another PUT would let stored evidence be replaced unnoticed.
    // Phones take this answer as sent and delete their copy, which is what must happen to it.
    if (f.erased) {
      throw new FieldError('file_already_uploaded', 'The personal data of this family was deleted, so this file is no longer needed and nothing more needs to be sent for it.', { kind: input.kind });
    }
    if (f.uploaded_at !== null) {
      throw new FieldError('file_already_uploaded', `The ${input.kind} file already reached the server, so nothing more needs to be sent for it.`, { kind: input.kind });
    }
    if (f.sha256 !== input.sha256 || f.size !== input.size || f.content_type !== input.contentType) throw this.mismatch(input.kind);
    const url = await this.files.presignPut(f.s3_key, f.content_type, f.size);
    return { url, expiresAt: new Date(Date.now() + PRESIGN_SECONDS * 1000).toISOString() };
  }

  /** Reads the stored object and marks the file uploaded when its SHA-256 and size are the declared ones; otherwise 409 `file_mismatch`. */
  async complete(sender: RequestCtx, deviceId: string, input: FileCompleteInput, ownOnly = false, locked?: string[]): Promise<{ ok: true }> {
    const ctx = await this.reach(sender, deviceId, input.collectionId, locked);
    const f = await this.declared(ctx, deviceId, input, ownOnly);
    // Already accepted (a repeat after a lost answer): success, and the stored object is not read again. The first completion did the check.
    if (f.uploaded_at !== null) return { ok: true };
    const head = f.erased ? { sha256: f.sha256, size: f.size } : await this.files.head(f.s3_key); // erased: the function only notes that the object must go
    if (!head || ('contentType' in head && head.contentType !== undefined && head.contentType !== f.content_type)) throw this.mismatch(input.kind);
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

  /**
   * The country of a handover this phone recorded or sent stays within reach for its files, also when it was locked down since.
   * `locked`: the sign-in is over and sends the files of these countries only; the others wait for the next sign-in.
   */
  private async reach(ctx: RequestCtx, deviceId: string, collectionId: string, locked?: string[]): Promise<RequestCtx> {
    const country = await withTx(ctx, async (tx) => (await sql<{ country: string | null }>`select app.field_handover_country(${collectionId}::uuid, ${deviceId}::uuid) as country`.execute(tx)).rows[0]!.country);
    if (country && locked && !locked.includes(country)) throw queueSigninDenied();
    return country && !ctx.countryIds.includes(country) ? { ...ctx, countryIds: [...ctx.countryIds, country] } : ctx;
  }

  /** The declared file of a collection the caller may send for; anything else is `file_not_expected`. `ownOnly` leaves relayed handovers out. */
  private async declared(ctx: RequestCtx, deviceId: string, { collectionId, kind }: FileCompleteInput, ownOnly: boolean): Promise<FileRow> {
    const f = await withTx(ctx, async (tx) => (await sql<FileRow>`
      select f.country_id, f.distribution_id, f.sha256, f.size, f.content_type, f.s3_key, f.uploaded_at, c.device_id, c.staff_user_id, coalesce(u.name_en, u.email) as staff_name,
        exists (select 1 from sync_batches b where b.id = c.batch_id and b.user_id = ${ctx.userId}::uuid and b.device_id = ${deviceId}::uuid) as relayed,
        f.kind in ('family_photo', 'document') and exists (select 1 from households h where h.id = c.household_id and h.erased_at is not null) as erased
      from collection_files f join collection_events c on c.id = f.collection_id join users u on u.id = c.staff_user_id
      where f.collection_id = ${collectionId}::uuid and f.kind = ${kind}`.execute(tx)).rows[0]);
    if (!f) {
      throw new FieldError('file_not_expected', 'This file was not declared by the handover it is for, so it was not accepted. Send the handover first, then its files.');
    }
    // The server already took the handover from this phone, so its declared files may follow, whatever the person may do now.
    const own = ctx.userId === f.staff_user_id && deviceId === f.device_id;
    if (!own && (ownOnly || !f.relayed)) {
      if (!ownOnly && !(await this.perms.can(ctx.userId, f.country_id, 'distributions'))) {
        throw new ForbiddenException({ error: 'permission_denied', message: 'You do not have the distributions permission in this country. Ask a System Admin if you need it.', params: { missingPermission: 'distributions', needsRole: rolesWith('distributions') } });
      }
      throw new FieldError('queue_owner_only', `These saved handovers belong to ${f.staff_name}, so only they can send them from the original phone. Ask a ${MANAGER} for help signing in.`, { ownerName: f.staff_name, needsRole: MANAGER });
    }
    return f;
  }

  private mismatch(kind: CollectionFileKind): FieldError {
    return new FieldError('file_mismatch', `The uploaded ${kind} file does not match what the phone declared, so it was not accepted. Send the file again from the phone.`, { kind });
  }
}

