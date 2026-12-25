import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import type { IntakeFileKind, IntakeFilePresign } from '@bms/shared';
import { pgCode } from '../../platform/errors';
import { withTx, type RequestCtx } from '../../platform/tx';
import { DocumentsService } from '../families/documents.service';
import { FILE_STORE, PRESIGN_SECONDS, type FileStore } from '../families/file-store';
import { FieldError, queueSigninDenied } from './field.errors';

/** What the sign-in may send: `items`, a queue-only sign-in, the registrations it listed; `locked`, one that is over, these countries. */
export interface IntakeFileScope { items?: string[] | undefined; locked?: string[] | undefined }

interface FileRow {
  id: string; country_id: string; submission_id: string; person_id: string; kind: IntakeFileKind; document_type_id: string | null;
  sha256: string; size: number; content_type: string; s3_key: string; uploaded_at: Date | null;
}

/**
 * The photos and signatures of a registration made on a phone. As for handovers (FilesService): declared by the registration, uploaded
 * straight to S3 with a presigned PUT, then completed here, where the stored object is checked against the declaration. Only the person
 * who sent the registration may send them, from the same phone, whatever they may do now.
 */
@Injectable()
export class IntakeFilesService {
  constructor(
    @Inject(FILE_STORE) private readonly files: FileStore,
    @Inject(DocumentsService) private readonly documents: DocumentsService,
  ) {}

  /** A five-minute URL to PUT the file to. Only for a declared file, with the declared hash, size and type. */
  async presign(sender: RequestCtx, deviceId: string, input: IntakeFilePresign, scope: IntakeFileScope): Promise<{ url: string; expiresAt: string }> {
    const { f } = await this.declared(sender, deviceId, input.fileId, scope);
    // An uploaded file is final: handing out another PUT would let stored evidence be replaced unnoticed.
    if (f.uploaded_at !== null) {
      throw new FieldError('file_already_uploaded', 'This file already reached the server, so nothing more needs to be sent for it.', { kind: shown(f.kind) });
    }
    if (f.sha256 !== input.sha256 || f.size !== input.size || f.content_type !== input.contentType) throw mismatch(f.kind);
    const url = await this.files.presignPut(f.s3_key, f.content_type, f.size);
    return { url, expiresAt: new Date(Date.now() + PRESIGN_SECONDS * 1000).toISOString() };
  }

  /** Reads the stored object, marks the file uploaded when it is the declared one, and files a document in the person's record. */
  async complete(sender: RequestCtx, deviceId: string, fileId: string, scope: IntakeFileScope): Promise<{ ok: true }> {
    const { ctx, f } = await this.declared(sender, deviceId, fileId, scope);
    // Already accepted (a repeat after a lost answer): the first completion did the check and the record.
    if (f.uploaded_at !== null) return { ok: true };
    const head = await this.files.head(f.s3_key);
    if (!head || (head.contentType !== undefined && head.contentType !== f.content_type)) throw mismatch(f.kind);
    try {
      await withTx(ctx, async (tx) => {
        // checks the hash and size again and locks the row, so a second completion at the same moment waits for this one
        await sql`select app.complete_intake_file(${f.id}::uuid, ${head.sha256}, ${head.size}::int)`.execute(tx);
        if (f.document_type_id === null) return;
        await this.documents.storeReceived(tx, {
          id: f.id, countryId: f.country_id, personId: f.person_id, documentTypeId: f.document_type_id, s3Key: f.s3_key, sha256: f.sha256, size: f.size, contentType: f.content_type,
        });
      });
    } catch (e) {
      if (pgCode(e) === 'BR409') throw mismatch(f.kind);
      throw e;
    }
    return { ok: true };
  }

  /**
   * The declared file, and the request with its country within reach: also after the sender lost the country or it was locked. An
   * undeclared id, another person's file and one sent from another phone get the same answer.
   */
  private async declared(sender: RequestCtx, deviceId: string, fileId: string, scope: IntakeFileScope): Promise<{ ctx: RequestCtx; f: FileRow }> {
    const country = await withTx(sender, async (tx) => (await sql<{ country: string | null }>`select app.field_intake_file_country(${fileId}::uuid, ${deviceId}::uuid) as country`.execute(tx)).rows[0]!.country);
    if (!country) {
      throw new FieldError('file_not_expected', 'No registration sent from this phone by this person declared this file, so it was not accepted. Send the registration first, then its files.');
    }
    if (scope.locked && !scope.locked.includes(country)) throw queueSigninDenied();
    const ctx = sender.countryIds.includes(country) ? sender : { ...sender, countryIds: [...sender.countryIds, country] };
    const f = await withTx(ctx, async (tx) => (await sql<FileRow>`
      select id, country_id, submission_id, person_id, kind, document_type_id, sha256, size, content_type, s3_key, uploaded_at
      from intake_files where id = ${fileId}::uuid`.execute(tx)).rows[0]!);
    if (scope.items && !scope.items.includes(f.submission_id)) throw queueSigninDenied();
    return { ctx, f };
  }
}

/** The kind as the refusals name it, the same words as for a handover: signature, strokes, thumbprint, document. */
const shown = (kind: IntakeFileKind): string => kind.replace('consent_', '');
const mismatch = (kind: IntakeFileKind) =>
  new FieldError('file_mismatch', `The uploaded ${shown(kind)} file does not match what the phone declared, so it was not accepted. Send the file again from the phone.`, { kind: shown(kind) });
