import { randomUUID } from 'node:crypto';
import { HttpException, Inject, Injectable } from '@nestjs/common';
import { sql, type Kysely } from 'kysely';
import { PUBLIC_MAX_FILES, PUBLIC_SEVERAL_FILES, PUBLIC_UPLOAD_HOURS, type PublicUploadConfirmInput, type PublicUploadInput } from '@bms/shared';
import { DB_TOKEN, type DB } from '../../platform/db';
import { runInRequestTx, type RequestCtx } from '../../platform/tx';
import { DocumentsService } from '../families/documents.service';
import type { IntakeUpload } from '../families/intake.service';
import { DraftRefusal, PUBLIC_APPLICATION_USER_ID, uploadsOf } from './drafts.service';

/**
 * The files of an application that was just sent. The page names a question it promised a file for; the person, the document type and the
 * place in storage come from the submission. Only the browser that sent the application (its draft cookie and submit key), only for two
 * hours, and only what was promised: nothing else can be written, and nothing can be read.
 */
@Injectable()
export class UploadsService {
  constructor(
    @Inject(DB_TOKEN) private readonly apiDb: Kysely<DB>,
    @Inject(DocumentsService) private readonly documents: DocumentsService,
  ) {}

  private within<T>(draftId: string, countryId: string, submitKey: string, fn: (tx: Kysely<DB>, ctx: RequestCtx, uploads: IntakeUpload[]) => Promise<T>): Promise<T> {
    const ctx: RequestCtx = { userId: PUBLIC_APPLICATION_USER_ID, countryIds: [countryId], requestId: randomUUID() };
    return runInRequestTx(this.apiDb, ctx, async (tx) => {
      await sql`select pg_advisory_xact_lock(hashtextextended(${draftId}, 0))`.execute(tx);
      const sent = (await sql<{ household_ids: string[] }>`
        select household_ids from public_drafts
        where id = ${draftId}::uuid and country_id = ${countryId}::uuid and submit_key = ${submitKey}
          and submitted_at > now() - make_interval(hours => ${PUBLIC_UPLOAD_HOURS}::int)`.execute(tx)).rows[0];
      if (!sent) throw new DraftRefusal(410, 'upload_closed');
      return fn(tx, ctx, await uploadsOf(tx, sent.household_ids));
    });
  }

  async request(draftId: string, countryId: string, body: PublicUploadInput): Promise<{ documentId: string; uploadUrl: string }> {
    return this.within(draftId, countryId, body.submitKey, async (tx, ctx, uploads) => {
      const slot = uploads.find((u) => u.personKey === body.personKey && u.question === body.question);
      if (!slot) throw new DraftRefusal(404, 'upload_not_expected');
      // questions of one person can share a document type: together they take as many files as each may have
      const room = uploads.filter((u) => u.personId === slot.personId && u.documentTypeId === slot.documentTypeId).reduce((n, u) => n + (PUBLIC_SEVERAL_FILES.includes(u.question) ? PUBLIC_MAX_FILES : 1), 0);
      const had = (await sql<{ n: number }>`
        select count(*)::int as n from documents where person_id = ${slot.personId}::uuid and document_type_id = ${slot.documentTypeId}::uuid and status = 'uploaded'`.execute(tx)).rows[0]!.n;
      if (had >= room) throw new DraftRefusal(409, 'upload_complete');
      return this.documents.requestUpload(ctx, countryId, slot.personId, { documentTypeId: slot.documentTypeId, contentType: body.contentType, size: body.size });
    });
  }

  async confirm(draftId: string, countryId: string, body: PublicUploadConfirmInput): Promise<void> {
    await this.within(draftId, countryId, body.submitKey, async (tx, ctx, uploads) => {
      if (!body.documentId) return;
      const d = (await sql<{ person_id: string; document_type_id: string }>`
        select person_id, document_type_id from documents where id = ${body.documentId}::uuid and country_id = ${countryId}::uuid`.execute(tx)).rows[0];
      if (!d || !uploads.some((u) => u.personId === d.person_id && u.documentTypeId === d.document_type_id)) throw new DraftRefusal(404, 'upload_not_expected');
      try {
        await this.documents.confirm(ctx, countryId, body.documentId);
      } catch (e) {
        if (e instanceof HttpException && e.getStatus() === 409) throw new DraftRefusal(409, 'upload_not_arrived');
        throw e;
      }
    });
  }
}
