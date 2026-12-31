import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { sql, type Kysely } from 'kysely';
import { PUBLIC_MAX_FILES, PUBLIC_SEVERAL_FILES, type DOCUMENT_CONTENT_TYPES } from '@bms/shared';
import type { DB } from '../../platform/db';
import { withTx, type RequestCtx } from '../../platform/tx';
import { DocumentsService } from './documents.service';
import type { IntakeUpload } from './intake.service';

/** How long after the submit the person who sent it may still add its files. Later, a file goes through the family's page. */
const UPLOAD_HOURS = 24;
export interface IntakeFileRequest { personKey: string; question: string; contentType: (typeof DOCUMENT_CONTENT_TYPES)[number]; size: number }

/**
 * The files a staff member attached to a registration they just sent. Intake-only staff may not open or change a family, so this is
 * their one way to add a file: only the sender, only what the form said it has, and nothing can be read. The person, the document type
 * and the place in storage come from the submission.
 */
@Injectable()
export class IntakeUploadsService {
  constructor(@Inject(DocumentsService) private readonly documents: DocumentsService) {}

  private async promised(tx: Kysely<DB>, ctx: RequestCtx, countryId: string, submissionId: string): Promise<IntakeUpload[]> {
    const r = (await sql<{ uploads: IntakeUpload[] | null; open: boolean }>`
      select payload -> '_uploads' as uploads, submitted_at > now() - make_interval(hours => ${UPLOAD_HOURS}::int) as open
      from intake_submissions where id = ${submissionId}::uuid and country_id = ${countryId}::uuid and created_by = ${ctx.userId}::uuid and status = 'submitted' for update`.execute(tx)).rows[0];
    if (!r) throw new NotFoundException('submission not found');
    if (!r.open) throw new ConflictException({ error: 'intake_uploads_closed', message: `Files can be added here for ${UPLOAD_HOURS} hours after the form is sent. A case worker can still add them on the family's page.` });
    return r.uploads ?? [];
  }

  request(ctx: RequestCtx, countryId: string, submissionId: string, body: IntakeFileRequest): Promise<{ documentId: string; uploadUrl: string }> {
    return withTx(ctx, async (tx) => {
      const uploads = await this.promised(tx, ctx, countryId, submissionId);
      const slot = uploads.find((u) => u.personKey === body.personKey && u.question === body.question);
      if (!slot) throw new NotFoundException('the form did not say it has this file');
      // questions of one person can share a document type: together they take as many files as each may have
      const room = uploads.filter((u) => u.personId === slot.personId && u.documentTypeId === slot.documentTypeId).reduce((n, u) => n + (PUBLIC_SEVERAL_FILES.includes(u.question) ? PUBLIC_MAX_FILES : 1), 0);
      const had = (await sql<{ n: number }>`
        select count(*)::int as n from documents where person_id = ${slot.personId}::uuid and document_type_id = ${slot.documentTypeId}::uuid and status = 'uploaded'`.execute(tx)).rows[0]!.n;
      if (had >= room) throw new ConflictException({ error: 'intake_upload_complete', message: 'This file was already received.' });
      return this.documents.requestUpload(ctx, countryId, slot.personId, { documentTypeId: slot.documentTypeId, contentType: body.contentType, size: body.size });
    });
  }

  confirm(ctx: RequestCtx, countryId: string, submissionId: string, documentId: string): Promise<{ documentId: string; status: string }> {
    return withTx(ctx, async (tx) => {
      const uploads = await this.promised(tx, ctx, countryId, submissionId);
      const d = (await sql<{ person_id: string; document_type_id: string }>`select person_id, document_type_id from documents where id = ${documentId}::uuid and country_id = ${countryId}::uuid`.execute(tx)).rows[0];
      if (!d || !uploads.some((u) => u.personId === d.person_id && u.documentTypeId === d.document_type_id)) throw new NotFoundException('document not found');
      const { status } = await this.documents.confirmInTx(tx, countryId, documentId);
      return { documentId, status };
    });
  }
}
