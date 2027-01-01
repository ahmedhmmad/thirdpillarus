import { randomUUID } from 'node:crypto';
import { ConflictException, Inject, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { sql, type Kysely } from 'kysely';
import {
  documentKey, documentPrefix, documentsEmailKey, documentsEmailPrefix,
  type DocumentArea,
  DocumentTypeCreateInput,
  DocumentTypePatchInput,
  type MissingDocumentInput,
  type Page,
  type UploadDocumentInput,
} from '@bms/shared';
import type { DB } from '../../platform/db';
import { pgCode } from '../../platform/errors';
import { withTx, type RequestCtx } from '../../platform/tx';
import { OutboxService } from '../messaging/outbox.service';
import { openReviewItem } from './review-items';
import { UploadLinksService } from './upload-links.service';
import { FILE_STORE, PRESIGN_SECONDS, type FileStore } from './file-store';

export interface DocumentTypeDto {
  id: string;
  nameAr: string;
  nameEn: string;
  area: DocumentArea;
  active: boolean;
  /** Upload fields of the forms that default to this type. */
  defaultFor: string[];
}

export interface DocumentDto {
  id: string;
  personId: string;
  documentType: { id: string; nameAr: string; nameEn: string; area: DocumentArea };
  status: string;
  missingReason: string | null;
  contentType: string | null;
  size: number | null;
  uploadedAt: string | null;
}

export interface MedicalNeedDto {
  id: string;
  personId: string;
  conditions: string[];
  diagnosis: string | null;
  treatment: string | null;
  urgency: string | null;
  mobility: string | null;
  evacuated: boolean;
  /** YYYY-MM-DD; null when none is recorded (an evacuated person with no date shows "Evacuation date missing"). */
  evacuatedOn: string | null;
  monthlyCost: { minor: string; currency: string } | null;
  details: unknown;
}

const EXT: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'application/pdf': 'pdf' };

/** True when the caller holds `medical` in this country (the API-side twin of app.can_medical). */
export const holdsMedical = (ctx: RequestCtx, countryId: string): boolean => ctx.medicalCountryIds?.includes(countryId) === true;

@Injectable()
export class DocumentsService {
  constructor(
    @Inject(FILE_STORE) private readonly files: FileStore,
    @Inject(OutboxService) private readonly outbox: OutboxService,
    @Inject(UploadLinksService) private readonly links: UploadLinksService,
  ) {}

  // ---- document types (global reference data)

  async listTypes(ctx: RequestCtx): Promise<Page<DocumentTypeDto>> {
    return withTx(ctx, async (tx) => ({ items: await this.typeRows(tx), nextCursor: null }));
  }

  private async typeRows(tx: Kysely<DB>, id?: string): Promise<DocumentTypeDto[]> {
    const r = await sql<{ id: string; name_ar: string; name_en: string; area: DocumentArea; active: boolean; default_for: string[] }>`
      select t.id, t.name_ar, t.name_en, t.area, t.active,
             coalesce((select array_agg(f.field order by f.field) from upload_field_defaults f where f.document_type_id = t.id), '{}') as default_for
      from document_types t
      where (${id ?? null}::uuid is null or t.id = ${id ?? null}::uuid)
      order by t.area, t.name_en, t.id`.execute(tx);
    return r.rows.map((x) => ({ id: x.id, nameAr: x.name_ar, nameEn: x.name_en, area: x.area, active: x.active, defaultFor: x.default_for }));
  }

  async createType(ctx: RequestCtx, input: DocumentTypeCreateInput): Promise<DocumentTypeDto> {
    return withTx(ctx, async (tx) => {
      try {
        const r = await sql<{ id: string }>`insert into document_types (name_ar, name_en, area) values (${input.nameAr}, ${input.nameEn}, ${input.area}) returning id`.execute(tx);
        return (await this.typeRows(tx, r.rows[0]!.id))[0]!;
      } catch (e) {
        if (pgCode(e) === '23505') throw new ConflictException({ error: 'duplicate_name' });
        throw e;
      }
    });
  }

  async patchType(ctx: RequestCtx, id: string, input: DocumentTypePatchInput): Promise<DocumentTypeDto> {
    return withTx(ctx, async (tx) => {
      const cur = await sql<{ area: string }>`select area from document_types where id = ${id}::uuid for update`.execute(tx);
      if (cur.rows.length === 0) throw new NotFoundException('document type not found');
      if (input.defaultFor && input.defaultFor.length > 0 && cur.rows[0]!.area === 'medical') {
        throw new UnprocessableEntityException({ error: 'medical_type_has_no_default', message: 'Medical types are chosen per file, they are never an upload default' });
      }
      try {
        await sql`update document_types set
            name_ar = coalesce(${input.nameAr ?? null}, name_ar),
            name_en = coalesce(${input.nameEn ?? null}, name_en),
            active = coalesce(${input.active ?? null}::boolean, active)
          where id = ${id}::uuid`.execute(tx);
      } catch (e) {
        if (pgCode(e) === '23505') throw new ConflictException({ error: 'duplicate_name' });
        throw e;
      }
      if (input.active === false) {
        // A type that is switched off is never an upload default; switching it back on does not restore the fields.
        await sql`delete from upload_field_defaults where document_type_id = ${id}::uuid`.execute(tx);
      } else if (input.defaultFor) {
        const fields = input.defaultFor;
        await sql`update upload_field_defaults set document_type_id = null where document_type_id = ${id}::uuid and not (field = any (${fields}::text[]))`.execute(tx);
        for (const f of fields) {
          await sql`insert into upload_field_defaults (field, document_type_id) values (${f}, ${id}::uuid)
                    on conflict (field) do update set document_type_id = excluded.document_type_id`.execute(tx);
        }
      }
      return (await this.typeRows(tx, id))[0]!;
    });
  }

  // ---- documents

  /** The person, and the type when the caller may use it. A medical type the caller cannot use does not exist for them. */
  private async personAndType(tx: Kysely<DB>, ctx: RequestCtx, countryId: string, personId: string, typeId: string, forUpload: boolean) {
    const p = await sql<{ id: string; household_id: string }>`
      select id, household_id from persons where id = ${personId}::uuid and country_id = ${countryId}::uuid`.execute(tx);
    if (p.rows.length === 0) throw new NotFoundException('person not found');
    const t = await sql<{ id: string; area: DocumentArea; active: boolean }>`select id, area, active from document_types where id = ${typeId}::uuid`.execute(tx);
    const type = t.rows[0];
    if (!type || type.area === 'distribution' || (type.area === 'medical' && !holdsMedical(ctx, countryId))) throw new NotFoundException('document type not found');
    if (forUpload && !type.active) throw new UnprocessableEntityException({ error: 'inactive_document_type' });
    return { household: p.rows[0]!.household_id, type };
  }

  async requestUpload(ctx: RequestCtx, countryId: string, personId: string, input: UploadDocumentInput): Promise<{ documentId: string; uploadUrl: string }> {
    return withTx(ctx, async (tx) => {
      const { household, type } = await this.personAndType(tx, ctx, countryId, personId, input.documentTypeId, true);
      // An upload fills the person's missing/requested slot for this type, or reuses a still-pending request, when there is one.
      const slot = await sql<{ id: string }>`
        select id from documents where person_id = ${personId}::uuid and document_type_id = ${type.id}::uuid and status in ('missing', 'requested', 'pending_upload')
        order by (status = 'pending_upload') desc, created_at limit 1 for update`.execute(tx);
      const documentId = slot.rows[0]?.id ?? randomUUID();
      const key = `${type.area === 'medical' ? 'medical' : 'docs'}/${countryId}/${personId}/${documentId}`;
      if (slot.rows[0]) {
        await sql`update documents set status = 'pending_upload', missing_reason = null, s3_key = ${key}, size_bytes = ${input.size}, content_type = ${input.contentType}
                  where id = ${documentId}::uuid`.execute(tx);
      } else {
        try {
          await sql`insert into documents (id, country_id, household_id, person_id, document_type_id, area, s3_key, size_bytes, content_type, status)
                    values (${documentId}::uuid, ${countryId}::uuid, ${household}::uuid, ${personId}::uuid, ${type.id}::uuid, ${type.area}, ${key}, ${input.size}, ${input.contentType}, 'pending_upload')`.execute(tx);
        } catch (e) {
          // documents_open_slot: a concurrent first upload for the same person and type created the pending row first.
          if (pgCode(e) === '23505') throw new ConflictException({ error: 'upload_in_progress' });
          throw e;
        }
      }
      return { documentId, uploadUrl: await this.files.presignPut(key, input.contentType, input.size) };
    });
  }

  async confirm(ctx: RequestCtx, countryId: string, id: string): Promise<{ documentId: string; status: string; sha256: string; size: number }> {
    return withTx(ctx, (tx) => this.confirmInTx(tx, countryId, id));
  }

  /** Confirms an upload inside the caller's transaction (signed sheets confirm and attach in one call). Works for every owner kind. */
  async confirmInTx(tx: Kysely<DB>, countryId: string, id: string): Promise<{ documentId: string; status: string; sha256: string; size: number }> {
    // RLS hides a medical document from a caller without `medical`: the same 404 as an unknown id.
    const r = await sql<{ id: string; person_id: string | null; household_id: string | null; status: string; s3_key: string | null; size_bytes: string | null; sha256: string | null; content_type: string | null }>`
      select id, person_id, household_id, status, s3_key, size_bytes::text, sha256, content_type from documents where id = ${id}::uuid and country_id = ${countryId}::uuid for update`.execute(tx);
    const d = r.rows[0];
    if (!d) throw new NotFoundException('document not found');
    if (d.status === 'uploaded') return { documentId: d.id, status: 'uploaded', sha256: d.sha256!, size: Number(d.size_bytes) };
    if (d.status !== 'pending_upload' || !d.s3_key) throw new ConflictException({ error: 'not_pending_upload' });
    const head = await this.files.head(d.s3_key);
    if (!head) throw new ConflictException({ error: 'not_uploaded', message: 'The file has not reached storage yet' });
    if (head.size !== Number(d.size_bytes)) throw new ConflictException({ error: 'size_mismatch' });
    if (head.contentType !== undefined && head.contentType !== d.content_type) throw new ConflictException({ error: 'content_type_mismatch' });
    await sql`update documents set status = 'uploaded', sha256 = ${head.sha256}, uploaded_at = now() where id = ${id}::uuid`.execute(tx);
    if (d.household_id) await this.resolved(tx, id, d.household_id); // a household's document always belongs to a person
    return { documentId: d.id, status: 'uploaded', sha256: head.sha256, size: head.size };
  }

  /**
   * A photo that came with a phone registration, stored and checked already: filed as uploaded in the caller's transaction. It fills the
   * person's missing or requested slot for the type; a pending upload is somebody's work on the web and is left alone. A file filed
   * before (the same key) changes nothing.
   */
  async storeReceived(tx: Kysely<DB>, d: { id: string; countryId: string; personId: string; documentTypeId: string; s3Key: string; sha256: string; size: number; contentType: string }): Promise<void> {
    const p = (await sql<{ household_id: string; filed: boolean }>`
      select p.household_id, exists (select 1 from documents x where x.country_id = p.country_id and x.person_id = p.id and x.s3_key = ${d.s3Key}) as filed
      from persons p where p.id = ${d.personId}::uuid and p.country_id = ${d.countryId}::uuid`.execute(tx)).rows[0];
    if (!p) throw new NotFoundException('person not found');
    if (p.filed) return;
    const slot = await sql<{ id: string }>`
      update documents set status = 'uploaded', missing_reason = null, s3_key = ${d.s3Key}, sha256 = ${d.sha256}, size_bytes = ${d.size}, content_type = ${d.contentType}, uploaded_at = now()
      where person_id = ${d.personId}::uuid and country_id = ${d.countryId}::uuid and document_type_id = ${d.documentTypeId}::uuid and status in ('missing', 'requested')
      returning id`.execute(tx);
    if (!slot.rows[0]) {
      await sql`insert into documents (id, country_id, household_id, person_id, document_type_id, area, s3_key, sha256, size_bytes, content_type, status, uploaded_at)
                values (${d.id}::uuid, ${d.countryId}::uuid, ${p.household_id}::uuid, ${d.personId}::uuid, ${d.documentTypeId}::uuid, 'general', ${d.s3Key}, ${d.sha256}, ${d.size}, ${d.contentType}, 'uploaded', now())`.execute(tx);
      return;
    }
    await this.resolved(tx, slot.rows[0].id, p.household_id);
  }

  /** The document is here: the missing-documents item closes with the last one, and a message still waiting is no longer true (one already sent stays). */
  private async resolved(tx: Kysely<DB>, id: string, householdId: string): Promise<void> {
    await this.closeMissingDocumentsItem(tx, householdId);
    await this.outbox.cancelUnsent(tx, documentPrefix(id), 'document_resolved');
  }

  /**
   * A presigned upload for a file owned by a partner or a distribution (signed sheets), through the same size, type and hash
   * checks as a person's file. The row is created pending; confirm (or attaching it as a signed sheet) finishes it.
   */
  async requestOwnerUpload(
    ctx: RequestCtx, countryId: string, owner: { kind: 'partner' | 'distribution'; id: string }, documentTypeId: string, input: { contentType: UploadDocumentInput['contentType']; size: number },
  ): Promise<{ documentId: string; uploadUrl: string }> {
    return withTx(ctx, async (tx) => {
      const exists = owner.kind === 'distribution'
        ? await sql`select 1 from distributions where id = ${owner.id}::uuid and country_id = ${countryId}::uuid`.execute(tx)
        : await sql`select 1 from partners where id = ${owner.id}::uuid`.execute(tx);
      if (exists.rows.length === 0) throw new NotFoundException({ error: owner.kind === 'distribution' ? 'distribution_not_found' : 'partner_not_found', message: `This ${owner.kind} was not found. Reload the page.` });
      const t = (await sql<{ area: DocumentArea; active: boolean }>`select area, active from document_types where id = ${documentTypeId}::uuid`.execute(tx)).rows[0];
      if (!t || t.area === 'medical' || (owner.kind === 'distribution') !== (t.area === 'distribution')) throw new NotFoundException('document type not found');
      if (!t.active) throw new UnprocessableEntityException({ error: 'inactive_document_type' });
      const documentId = randomUUID();
      const key = `docs/${countryId}/${owner.kind}/${owner.id}/${documentId}`;
      await sql`insert into documents (id, country_id, partner_id, distribution_id, document_type_id, area, s3_key, size_bytes, content_type, status)
                values (${documentId}::uuid, ${countryId}::uuid, ${owner.kind === 'partner' ? owner.id : null}::uuid, ${owner.kind === 'distribution' ? owner.id : null}::uuid,
                        ${documentTypeId}::uuid, ${t.area}, ${key}, ${input.size}, ${input.contentType}, 'pending_upload')`.execute(tx);
      return { documentId, uploadUrl: await this.files.presignPut(key, input.contentType, input.size) };
    });
  }

  async markMissing(ctx: RequestCtx, countryId: string, personId: string, input: MissingDocumentInput): Promise<{ documentId: string; status: 'missing' }> {
    return withTx(ctx, async (tx) => {
      const { household, type } = await this.personAndType(tx, ctx, countryId, personId, input.documentTypeId, false);
      const open = await sql<{ id: string }>`
        update documents set status = 'missing', missing_reason = ${input.reason}, s3_key = null, size_bytes = null, content_type = null
        where person_id = ${personId}::uuid and document_type_id = ${type.id}::uuid and status in ('missing', 'requested', 'pending_upload')
        returning id`.execute(tx);
      let documentId = open.rows[0]?.id;
      if (!documentId) {
        const ins = await sql<{ id: string }>`
          insert into documents (country_id, household_id, person_id, document_type_id, area, status, missing_reason)
          values (${countryId}::uuid, ${household}::uuid, ${personId}::uuid, ${type.id}::uuid, ${type.area}, 'missing', ${input.reason}) returning id`.execute(tx);
        documentId = ins.rows[0]!.id;
      }
      await this.afterMarkedMissing(tx, { documentId, personId, householdId: household, countryId, documentTypeId: type.id, area: type.area });
      return { documentId, status: 'missing' };
    });
  }

  /**
   * Opens the household's `missing_documents` review item, or reuses the open one. A MEDICAL document marked missing opens nothing:
   * the queue is read without `medical`, so an item would show that the household has medical records.
   */
  protected async afterMarkedMissing(tx: Kysely<DB>, doc: { documentId: string; personId: string; householdId: string; countryId: string; documentTypeId: string; area: DocumentArea }): Promise<void> {
    if (doc.area !== 'general') return;
    await openReviewItem(tx, 'missing_documents', { countryId: doc.countryId, householdId: doc.householdId });
    // The message names no document. Off by default (4c): then nothing is written.
    if (!(await this.outbox.typeEnabled(tx, doc.countryId, 'additional_document'))) return;
    await this.emailMissingDocuments(tx, doc.householdId);
    // missingNo = earlier messages for this slot + 1 (the slot row is locked by the update/insert above). A message still waiting covers a re-mark.
    const prefix = documentPrefix(doc.documentId);
    const prior = (await sql<{ n: number; waiting: number }>`
      select count(*)::int n, (count(*) filter (where status = 'queued'))::int waiting from outbox_messages
      where left(idempotency_key, length(${prefix})) = ${prefix}`.execute(tx)).rows[0]!;
    if (prior.waiting > 0) return;
    await this.outbox.queueHouseholdMessage(tx, {
      purpose: 'additional_document', householdId: doc.householdId, personId: doc.personId, trigger: doc.documentId,
      idempotencyKey: documentKey(doc.documentId, prior.n + 1),
    });
  }

  /**
   * The email to the head of the family: every document still missing, with the private link to send them. It names what is missing when it goes,
   * so papers marked missing one after the other come in one email; the worker drops it when nothing is missing any more.
   */
  private async emailMissingDocuments(tx: Kysely<DB>, householdId: string): Promise<void> {
    const prefix = documentsEmailPrefix(householdId);
    const prior = (await sql<{ n: number; waiting: number }>`
      select count(*)::int n, (count(*) filter (where status = 'queued'))::int waiting from outbox_messages where left(idempotency_key, length(${prefix})) = ${prefix}`.execute(tx)).rows[0]!;
    if (prior.waiting > 0) return;
    const head = (await sql<{ id: string }>`select id from persons where household_id = ${householdId}::uuid and role_in_household = 'head' and not deceased order by id::text limit 1`.execute(tx)).rows[0];
    if (!head) return;
    await this.outbox.queueHouseholdEmail(tx, {
      purpose: 'additional_document', householdId, personId: head.id, trigger: householdId, idempotencyKey: documentsEmailKey(householdId, prior.n + 1),
      settleMinutes: 10, makeLink: () => this.links.issue(tx, householdId),
    });
  }

  /** When the last missing or requested slot of a household is filled, its open `missing_documents` item is done (decided by the uploader). */
  private async closeMissingDocumentsItem(tx: Kysely<DB>, householdId: string): Promise<void> {
    await sql`
      update review_items set status = 'done', decision = '{"auto":"documents_complete"}'::jsonb, decided_by = app.setting_uuid('app.user_id'), decided_at = now()
      where household_id = ${householdId}::uuid and kind = 'missing_documents' and status = 'open'
        and not exists (select 1 from documents d where d.household_id = ${householdId}::uuid and d.area = 'general' and d.status in ('missing', 'requested'))`.execute(tx);
  }

  /** `url` saves the file; `viewUrl` shows it in the page. Both come from one request, so one opening is one audit row. */
  async url(ctx: RequestCtx, countryId: string, id: string): Promise<{ url: string; viewUrl: string; expiresInSeconds: number }> {
    return withTx(ctx, async (tx) => {
      const r = await sql<{ id: string; person_id: string; household_id: string; area: string; status: string; s3_key: string | null; content_type: string | null }>`
        select id, person_id, household_id, area, status, s3_key, content_type from documents where id = ${id}::uuid and country_id = ${countryId}::uuid`.execute(tx);
      const d = r.rows[0];
      if (!d) throw new NotFoundException('document not found');
      if (d.status !== 'uploaded' || !d.s3_key) throw new ConflictException({ error: 'not_uploaded' });
      await sql`select app.audit_business('document_view', null, ${JSON.stringify({ documentId: d.id, personId: d.person_id, householdId: d.household_id, countryId, area: d.area })}::jsonb)`.execute(tx);
      const ext = EXT[d.content_type ?? ''] ?? 'bin';
      return {
        url: await this.files.presignGet(d.s3_key, `${d.id}.${ext}`),
        viewUrl: await this.files.presignView(d.s3_key, d.content_type ?? 'application/octet-stream'),
        expiresInSeconds: PRESIGN_SECONDS,
      };
    });
  }

  /** A short-lived download link for a stored file the caller has already been authorised to see (signed sheets). */
  async downloadLink(s3Key: string, id: string, contentType: string | null): Promise<{ url: string; expiresInSeconds: number }> {
    return { url: await this.files.presignGet(s3Key, `${id}.${EXT[contentType ?? ''] ?? 'bin'}`), expiresInSeconds: PRESIGN_SECONDS };
  }

  // ---- reads used by the household record (Task 8)

  /** Documents of one household. Medical documents come back only when the caller holds `medical` (RLS says so too). */
  async forHousehold(tx: Kysely<DB>, ctx: RequestCtx, countryId: string, householdId: string): Promise<DocumentDto[]> {
    const medical = holdsMedical(ctx, countryId);
    const r = await sql<{ id: string; person_id: string; type_id: string; name_ar: string; name_en: string; area: DocumentArea; status: string; missing_reason: string | null; content_type: string | null; size_bytes: string | null; uploaded_at: Date | null }>`
      select d.id, d.person_id, t.id as type_id, t.name_ar, t.name_en, t.area, d.status, d.missing_reason, d.content_type, d.size_bytes::text, d.uploaded_at
      from documents d join document_types t on t.id = d.document_type_id
      where d.household_id = ${householdId}::uuid and d.country_id = ${countryId}::uuid and (d.area = 'general' or ${medical}::boolean)
      order by d.created_at, d.id`.execute(tx);
    return r.rows.map((x) => ({
      id: x.id,
      personId: x.person_id,
      documentType: { id: x.type_id, nameAr: x.name_ar, nameEn: x.name_en, area: x.area },
      status: x.status,
      missingReason: x.missing_reason,
      contentType: x.content_type,
      size: x.size_bytes === null ? null : Number(x.size_bytes),
      uploadedAt: x.uploaded_at ? x.uploaded_at.toISOString() : null,
    }));
  }

  /** Medical needs of one household's people, or null when the caller does not hold `medical` (the key is then left out). */
  async medicalNeedsForHousehold(tx: Kysely<DB>, ctx: RequestCtx, countryId: string, householdId: string): Promise<MedicalNeedDto[] | null> {
    if (!holdsMedical(ctx, countryId)) return null;
    const r = await sql<{ id: string; person_id: string; conditions: string[]; diagnosis: string | null; treatment: string | null; urgency: string | null; mobility: string | null; evacuated: boolean; evacuated_on: string | null; minor: string | null; currency: string | null; details: unknown }>`
      select m.id, m.person_id, m.conditions, m.diagnosis, m.treatment, m.urgency, m.mobility, m.evacuated, m.evacuated_on::text as evacuated_on, m.monthly_cost_minor::text as minor, m.monthly_cost_currency as currency, m.details
      from medical_needs m join persons p on p.id = m.person_id
      where p.household_id = ${householdId}::uuid and m.country_id = ${countryId}::uuid
      order by m.created_at, m.id`.execute(tx);
    return r.rows.map((x) => ({
      id: x.id, personId: x.person_id, conditions: x.conditions, diagnosis: x.diagnosis, treatment: x.treatment, urgency: x.urgency,
      mobility: x.mobility, evacuated: x.evacuated, evacuatedOn: x.evacuated_on, monthlyCost: x.minor === null ? null : { minor: x.minor, currency: x.currency!.trim() }, details: x.details,
    }));
  }
}
