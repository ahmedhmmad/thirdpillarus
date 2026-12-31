import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { sql, type Kysely, type RawBuilder } from 'kysely';
import type { UploadDocumentInput } from '@bms/shared';
import type { DB } from '../../platform/db';
import { withTx, type RequestCtx } from '../../platform/tx';
import { DocumentsService } from '../families/documents.service';
import { DistributionError } from './distributions.errors';

export interface PrintHeader {
  ref: string;
  title: string;
  programNameAr: string;
  programNameEn: string;
  /** YYYY-MM-DD */
  date: string;
  /** HH:MM, or null when the distribution has no time range */
  startTime: string | null;
  endTime: string | null;
  locationName: string;
  locationAddress: string;
  /** The count line is built by the web in the user's language: "{number} {unit}". */
  count: { number: number; unit: 'household' | 'person' };
}

export interface PrintRow { n: number; ref: string; guardianName: string | null; beneficiaryName: string; phone: string | null }

export interface PrintSheet { distribution: PrintHeader; kind: 'general' | 'person'; rows: PrintRow[] }

export interface SignedSheetView {
  id: string;
  documentId: string;
  contentType: string | null;
  size: number | null;
  attachedAt: string;
  attachedBy: { id: string; name: string | null };
  removedAt: string | null;
  removedBy: { id: string; name: string | null } | null;
}

interface SheetDbRow {
  id: string; document_id: string; content_type: string | null; size_bytes: string | null; attached_at: Date; attached_by: string; attached_name: string | null;
  removed_at: Date | null; removed_by: string | null; removed_name: string | null;
}

const toView = (r: SheetDbRow): SignedSheetView => ({
  id: r.id,
  documentId: r.document_id,
  contentType: r.content_type,
  size: r.size_bytes === null ? null : Number(r.size_bytes),
  attachedAt: r.attached_at.toISOString(),
  attachedBy: { id: r.attached_by, name: r.attached_name },
  removedAt: r.removed_at ? r.removed_at.toISOString() : null,
  removedBy: r.removed_by ? { id: r.removed_by, name: r.removed_name } : null,
});

/** The printed A4 sheet's data and the signed, scanned copies that come back. Files reuse the Phase 2 documents path. */
@Injectable()
export class SheetsService {
  constructor(@Inject(DocumentsService) private readonly documents: DocumentsService) {}

  private async distribution(tx: Kysely<DB>, countryId: string, id: string, lock = false) {
    const q = lock
      ? sql<{ id: string; status: string; closed_without_sheet: boolean }>`select id, status, closed_without_sheet from distributions where id = ${id}::uuid and country_id = ${countryId}::uuid for update`
      : sql<{ id: string; status: string; closed_without_sheet: boolean }>`select id, status, closed_without_sheet from distributions where id = ${id}::uuid and country_id = ${countryId}::uuid`;
    const d = (await q.execute(tx)).rows[0];
    if (!d) throw new NotFoundException({ error: 'distribution_not_found', message: 'This distribution is not in this country. Check the link or pick it from the list.' });
    return d;
  }

  /**
   * One row per listed recipient (removed ones are left off), ordered by household reference, then beneficiary.
   * For a person distribution the guardian (the household head) is shown next to each child; for a household one the
   * beneficiary is the head and there is no guardian value. The phone is the head's own contact number, or null.
   * Each call writes one `sheet_printed` audit row with the row count only: the sheet lists phone numbers, the audit never does.
   */
  async printRows(ctx: RequestCtx, countryId: string, distributionId: string): Promise<PrintSheet> {
    return withTx(ctx, async (tx) => {
      await this.distribution(tx, countryId, distributionId);
      const h = (await sql<{
        ref_code: string; title: string; name_ar: string; name_en: string; date: string; start_time: string | null; end_time: string | null;
        location_name: string; location_address: string; unit: 'household' | 'person';
      }>`
        select d.ref_code, app.family_facing_title(d.title, d.program_id) as title, coalesce(p.public_name_ar, p.name_ar) as name_ar, coalesce(p.public_name_en, p.name_en) as name_en, to_char(d.date, 'YYYY-MM-DD') as date,
               to_char(d.start_time, 'HH24:MI') as start_time, to_char(d.end_time, 'HH24:MI') as end_time,
               l.name as location_name, l.address as location_address, d.unit
        from distributions d join programs p on p.id = d.program_id join locations l on l.id = d.location_id
        where d.id = ${distributionId}::uuid`.execute(tx)).rows[0]!;
      const rows = (await sql<{ ref: string; guardian: string | null; beneficiary: string; phone: string | null }>`
        select h.ref_code as ref,
               case when ${h.unit} = 'person' then coalesce(hd.name_ar, hd.name_en) end as guardian,
               coalesce(b.name_ar, b.name_en, '') as beneficiary,
               (select n.e164 from person_contacts c join phone_numbers n on n.id = c.phone_number_id
                 where c.person_id = hd.id and c.country_id = r.country_id and c.contact_role = 'own'
                 order by c.created_at, c.id limit 1) as phone
        from distribution_recipients r
        join households h on h.id = r.household_id
        left join lateral (select p.id, p.name_ar, p.name_en from persons p
                            where p.household_id = h.id and p.role_in_household = 'head' and not p.deceased
                            order by p.created_at, p.id limit 1) hd on true
        left join lateral (select p.id, p.name_ar, p.name_en from persons p where p.id = case when ${h.unit} = 'person' then r.person_id else hd.id end) b on true
        where r.distribution_id = ${distributionId}::uuid and r.status <> 'removed'
        order by h.ref_code, coalesce(b.name_ar, b.name_en, ''), r.id`.execute(tx)).rows;
      const out: PrintRow[] = rows.map((r, i) => ({ n: i + 1, ref: r.ref, guardianName: r.guardian, beneficiaryName: r.beneficiary, phone: r.phone }));
      await sql`select app.audit_business('sheet_printed', null, ${JSON.stringify({ distributionId, countryId, count: out.length })}::jsonb)`.execute(tx);
      return {
        distribution: {
          ref: h.ref_code, title: h.title, programNameAr: h.name_ar, programNameEn: h.name_en, date: h.date, startTime: h.start_time, endTime: h.end_time,
          locationName: h.location_name, locationAddress: h.location_address, count: { number: out.length, unit: h.unit },
        },
        kind: h.unit === 'person' ? 'person' : 'general',
        rows: out,
      };
    });
  }

  /** A presigned upload of a signed sheet (document type `signed_sheet`); attach it afterwards. */
  async requestUpload(ctx: RequestCtx, countryId: string, distributionId: string, input: Pick<UploadDocumentInput, 'contentType' | 'size'>): Promise<{ documentId: string; uploadUrl: string }> {
    const typeId = await withTx(ctx, async (tx) => (await sql<{ id: string }>`select id from document_types where area = 'distribution' and name_en = 'Signed Sheet'`.execute(tx)).rows[0]!.id);
    return this.documents.requestOwnerUpload(ctx, countryId, { kind: 'distribution', id: distributionId }, typeId, input);
  }

  private async view(tx: Kysely<DB>, where: RawBuilder<unknown>): Promise<SignedSheetView[]> {
    const r = await sql<SheetDbRow>`
      select s.id, s.document_id, d.content_type, d.size_bytes::text, s.attached_at, s.attached_by, ua.name_en as attached_name,
             s.removed_at, s.removed_by, ur.name_en as removed_name
      from signed_sheets s
      join documents d on d.id = s.document_id
      left join users ua on ua.id = s.attached_by
      left join users ur on ur.id = s.removed_by
      where ${where}
      order by (s.removed_at is not null), s.attached_at, s.id`.execute(tx);
    return r.rows.map(toView);
  }

  /** Non-removed sheets first (oldest first), then the removed ones, which stay listed for the record. */
  async list(ctx: RequestCtx, countryId: string, distributionId: string): Promise<SignedSheetView[]> {
    return withTx(ctx, async (tx) => {
      await this.distribution(tx, countryId, distributionId);
      return this.view(tx, sql`s.distribution_id = ${distributionId}::uuid`);
    });
  }

  /**
   * A short-lived link to a signed sheet's file (removed ones too: they stay on record). The document must be a sheet of this
   * distribution; anything else is 404. Writes a `document_view` audit row with the distribution and document ids.
   */
  async url(ctx: RequestCtx, countryId: string, distributionId: string, documentId: string): Promise<{ url: string; expiresInSeconds: number }> {
    return withTx(ctx, async (tx) => {
      await this.distribution(tx, countryId, distributionId);
      const r = (await sql<{ id: string; s3_key: string | null; content_type: string | null; sheet_id: string }>`
        select d.id, d.s3_key, d.content_type, s.id as sheet_id from signed_sheets s join documents d on d.id = s.document_id
        where s.distribution_id = ${distributionId}::uuid and s.document_id = ${documentId}::uuid`.execute(tx)).rows[0];
      if (!r || !r.s3_key) throw new DistributionError('sheet_not_found', 'This signed sheet was not found on this distribution. Reload the page.');
      await sql`select app.audit_business('document_view', null, ${JSON.stringify({ documentId: r.id, sheetId: r.sheet_id, distributionId, countryId, area: 'distribution' })}::jsonb)`.execute(tx);
      return this.documents.downloadLink(r.s3_key, r.id, r.content_type);
    });
  }

  /**
   * Attaches an uploaded file of this distribution as a signed sheet; a file still pending upload is confirmed first.
   * On a distribution closed without a sheet, the flag is cleared.
   */
  async attach(ctx: RequestCtx, countryId: string, distributionId: string, documentId: string): Promise<SignedSheetView> {
    return withTx(ctx, async (tx) => {
      const dist = await this.distribution(tx, countryId, distributionId, true);
      if (dist.status === 'cancelled') throw new DistributionError('distribution_cancelled', 'This distribution was cancelled, so no sheet can be attached to it.');
      const d = (await sql<{ status: string; distribution_id: string | null; type_area: string | null }>`
        select d.status, d.distribution_id, t.area as type_area
        from documents d join document_types t on t.id = d.document_type_id
        where d.id = ${documentId}::uuid and d.country_id = ${countryId}::uuid`.execute(tx)).rows[0];
      if (!d) {
        throw new NotFoundException({ error: 'document_not_found', message: 'This file does not exist or is not in your countries. Upload it again, then attach it.' });
      }
      if (d.distribution_id !== distributionId || d.type_area !== 'distribution') {
        throw new DistributionError('document_not_signed_sheet', 'This file is not a signed sheet of this distribution. Upload it again from this distribution as a signed sheet.');
      }
      const existing = (await sql<{ id: string; removed_at: Date | null }>`select id, removed_at from signed_sheets where document_id = ${documentId}::uuid`.execute(tx)).rows[0];
      if (existing) {
        if (existing.removed_at) throw new DistributionError('sheet_removed', 'This file was removed from the signed sheets and cannot be attached again. Upload it again to attach it.');
        return (await this.view(tx, sql`s.id = ${existing.id}::uuid`))[0]!;
      }
      if (d.status === 'pending_upload') await this.documents.confirmInTx(tx, countryId, documentId);
      else if (d.status !== 'uploaded') {
        throw new ConflictException({ error: 'document_not_uploaded', message: 'This file has not finished uploading. Finish the upload, then attach it.' });
      }
      const id = (await sql<{ id: string }>`
        insert into signed_sheets (country_id, distribution_id, document_id) values (${countryId}::uuid, ${distributionId}::uuid, ${documentId}::uuid) returning id`.execute(tx)).rows[0]!.id;
      if (dist.status === 'closed' && dist.closed_without_sheet) {
        await sql`update distributions set closed_without_sheet = false where id = ${distributionId}::uuid`.execute(tx);
      }
      return (await this.view(tx, sql`s.id = ${id}::uuid`))[0]!;
    });
  }

  /**
   * Sets removed_at and removed_by; the file and the audit trail stay. Removing the last sheet of a closed distribution
   * brings the "closed without a signed sheet" flag back, so the alert shows again.
   */
  async remove(ctx: RequestCtx, countryId: string, distributionId: string, sheetId: string): Promise<void> {
    await withTx(ctx, async (tx) => {
      const dist = await this.distribution(tx, countryId, distributionId, true);
      const s = (await sql<{ removed_at: Date | null }>`select removed_at from signed_sheets where id = ${sheetId}::uuid and distribution_id = ${distributionId}::uuid`.execute(tx)).rows[0];
      if (!s) throw new DistributionError('sheet_not_found', 'This signed sheet was not found on this distribution. Reload the page.');
      if (s.removed_at) return;
      await sql`update signed_sheets set removed_at = now(), removed_by = ${ctx.userId}::uuid where id = ${sheetId}::uuid`.execute(tx);
      if (dist.status === 'closed') {
        await sql`update distributions set closed_without_sheet = true
          where id = ${distributionId}::uuid and not exists (select 1 from signed_sheets where distribution_id = ${distributionId}::uuid and removed_at is null)`.execute(tx);
      }
    });
  }
}
