import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { sql, type Kysely } from 'kysely';
import type { Page, PageQuery, PartnerDocumentInput, PartnerInput, PartnerPatchInput } from '@bms/shared';
import type { DB } from '../../platform/db';
import { decodeCursor, toPage } from '../../platform/pagination';
import { withTx, type RequestCtx } from '../../platform/tx';
import { DocumentsService } from '../families/documents.service';
import { DistributionError } from './distributions.errors';

export interface PartnerRow {
  id: string;
  name: string;
  type: string;
  registrationId: string | null;
  country: string | null;
  address: string | null;
  mediaUrl: string | null;
  contactName: string | null;
  contactEmail: string | null;
  contactPhone: string | null;
  status: 'draft' | 'active';
  createdAt: string;
  /** Programs the partner funds ("Programs funded"). */
  programIds: string[];
}
export interface PartnerDocumentRow { id: string; docType: string; documentId: string; signedOn: string | null; state: 'active' | 'previous'; createdAt: string }
export interface PartnerDetail extends PartnerRow {
  programs: { id: string; code: string; nameAr: string; nameEn: string }[];
  /** Active ones first, then previous, newest first inside each. */
  documents: PartnerDocumentRow[];
}
export interface PartnerSnapshot {
  programs: { id: string; code: string; nameAr: string; nameEn: string }[];
  /** Closed distributions this partner covered, newest first. */
  distributions: { id: string; reference: string; date: string; families: number; people: number; usdTotal: string }[];
  families: number;
  people: number;
  /** USD minor units as a decimal string. */
  usdTotal: string;
}

interface Raw {
  id: string; name: string; type: string; registration_id: string | null; country: string | null; address: string | null; media_url: string | null;
  contact_name: string | null; contact_email: string | null; contact_phone: string | null; status: 'draft' | 'active'; created_at: Date;
}
const COLS = sql`id, name, type, registration_id, country, address, media_url, contact_name, contact_email, contact_phone, status, created_at`;
const toRow = (r: Raw, programIds: string[] = []): PartnerRow => ({
  id: r.id, name: r.name, type: r.type, registrationId: r.registration_id, country: r.country, address: r.address, mediaUrl: r.media_url,
  contactName: r.contact_name, contactEmail: r.contact_email, contactPhone: r.contact_phone, status: r.status, createdAt: r.created_at.toISOString(), programIds,
});

/** What an active partner must have, in the names the API and the web use. */
const ACTIVE_FIELDS = ['name', 'type', 'country', 'address', 'contactName', 'contactEmail', 'contactPhone'] as const;

export function missingForActive(p: Partial<Record<(typeof ACTIVE_FIELDS)[number], string | null | undefined>>): string[] {
  return ACTIVE_FIELDS.filter((f) => !p[f] || String(p[f]).trim() === '');
}
function assertComplete(p: Parameters<typeof missingForActive>[0]): void {
  const missing = missingForActive(p);
  if (missing.length > 0) {
    throw new DistributionError('partner_incomplete', `This partner cannot be saved as active yet. Fill in: ${missing.join(', ')}.`, { fields: missing.join(', '), missing });
  }
}

const partnerNotFound = () => new NotFoundException({ error: 'partner_not_found', message: 'This partner does not exist. Reload the partner list; it may have been removed.' });
const programNotFound = (programId: string) => new NotFoundException({
  error: 'program_not_found', programId, message: 'This program does not exist. Reload the program list; it may have been removed.',
});

/** Partners belong to the organization, not to a country: any country's holder of `partners` reads and edits them (the API checks the permission). */
@Injectable()
export class PartnersService {
  constructor(@Inject(DocumentsService) private readonly documents: DocumentsService) {}

  private async programIds(tx: Kysely<DB>, partnerIds: string[]): Promise<Map<string, string[]>> {
    const m = new Map<string, string[]>();
    if (partnerIds.length === 0) return m;
    const r = await sql<{ partner_id: string; program_id: string }>`select partner_id, program_id from program_partners
      where partner_id = any (${partnerIds}::uuid[]) order by program_id`.execute(tx);
    for (const x of r.rows) m.set(x.partner_id, [...(m.get(x.partner_id) ?? []), x.program_id]);
    return m;
  }

  list(ctx: RequestCtx, q: PageQuery & { q?: string; status?: 'draft' | 'active' }): Promise<Page<PartnerRow>> {
    const after = decodeCursor(q.cursor);
    const term = q.q?.toLowerCase() ?? null;
    return withTx(ctx, async (tx) => {
      const rows = (await sql<Raw>`select ${COLS} from partners
        where (${after}::uuid is null or id > ${after}::uuid)
          and (${q.status ?? null}::text is null or status = ${q.status ?? null}::text)
          and (${term}::text is null or strpos(lower(name), ${term}::text) > 0)
        order by id limit ${q.limit + 1}`.execute(tx)).rows;
      const page = toPage(rows, q);
      const programs = await this.programIds(tx, page.items.map((p) => p.id));
      return { items: page.items.map((r) => toRow(r, programs.get(r.id))), nextCursor: page.nextCursor };
    });
  }

  async get(ctx: RequestCtx, id: string): Promise<PartnerDetail> {
    return withTx(ctx, async (tx) => {
      const r = (await sql<Raw>`select ${COLS} from partners where id = ${id}::uuid`.execute(tx)).rows[0];
      if (!r) throw partnerNotFound();
      const programs = (await sql<{ id: string; code: string; name_ar: string; name_en: string }>`
        select p.id, p.code, p.name_ar, p.name_en from program_partners pp join programs p on p.id = pp.program_id
        where pp.partner_id = ${id}::uuid order by p.code, p.id`.execute(tx)).rows.map((p) => ({ id: p.id, code: p.code, nameAr: p.name_ar, nameEn: p.name_en }));
      const documents = (await sql<{ id: string; doc_type: string; document_id: string; signed_on: string | null; state: 'active' | 'previous'; created_at: Date }>`
        select id, doc_type, document_id, to_char(signed_on, 'YYYY-MM-DD') as signed_on, state, created_at from partner_documents
        where partner_id = ${id}::uuid order by (state = 'active') desc, created_at desc, id`.execute(tx)).rows
        .map((d) => ({ id: d.id, docType: d.doc_type, documentId: d.document_id, signedOn: d.signed_on, state: d.state, createdAt: d.created_at.toISOString() }));
      return { ...toRow(r, programs.map((p) => p.id)), programs, documents };
    });
  }

  create(ctx: RequestCtx, input: PartnerInput & { status?: 'draft' | 'active' }): Promise<PartnerRow> {
    const status = input.status ?? 'draft';
    if (status === 'active') assertComplete(input);
    return withTx(ctx, async (tx) =>
      toRow((await sql<Raw>`insert into partners (name, type, registration_id, country, address, media_url, contact_name, contact_email, contact_phone, status, created_by)
        values (${input.name}, ${input.type}, ${input.registrationId ?? null}, ${input.country ?? null}, ${input.address ?? null}, ${input.mediaUrl ?? null},
                ${input.contactName ?? null}, ${input.contactEmail ?? null}, ${input.contactPhone ?? null}, ${status}, ${ctx.userId}::uuid)
        returning ${COLS}`.execute(tx)).rows[0]!));
  }

  patch(ctx: RequestCtx, id: string, input: PartnerPatchInput): Promise<PartnerRow> {
    return withTx(ctx, async (tx) => {
      const cur = (await sql<Raw>`select ${COLS} from partners where id = ${id}::uuid for update`.execute(tx)).rows[0];
      if (!cur) throw partnerNotFound();
      const has = (k: keyof PartnerPatchInput) => input[k] !== undefined;
      const next = {
        name: input.name ?? cur.name, type: input.type ?? cur.type,
        registrationId: has('registrationId') ? input.registrationId! : cur.registration_id,
        country: input.country ?? cur.country, address: input.address ?? cur.address, mediaUrl: has('mediaUrl') ? input.mediaUrl! : cur.media_url,
        contactName: input.contactName ?? cur.contact_name, contactEmail: input.contactEmail ?? cur.contact_email, contactPhone: input.contactPhone ?? cur.contact_phone,
        status: input.status ?? cur.status,
      };
      // An active partner stays complete, whether it is being activated or edited.
      if (next.status === 'active') assertComplete(next);
      const r = await sql<Raw>`update partners set name = ${next.name}, type = ${next.type}, registration_id = ${next.registrationId}, country = ${next.country},
          address = ${next.address}, media_url = ${next.mediaUrl}, contact_name = ${next.contactName}, contact_email = ${next.contactEmail},
          contact_phone = ${next.contactPhone}, status = ${next.status}
        where id = ${id}::uuid returning ${COLS}`.execute(tx);
      const programs = await this.programIds(tx, [id]);
      return toRow(r.rows[0]!, programs.get(id));
    });
  }

  /**
   * A short-lived link to one of this partner's files (any state, previous ones too). The document must be attached to this
   * partner, else 404 document_not_found. Writes a `document_view` audit row with the partner and document ids.
   */
  url(ctx: RequestCtx, partnerId: string, documentId: string): Promise<{ url: string; expiresInSeconds: number }> {
    return withTx(ctx, async (tx) => {
      const r = (await sql<{ id: string; s3_key: string | null; content_type: string | null; pd: string }>`
        select d.id, d.s3_key, d.content_type, p.id as pd from partner_documents p join documents d on d.id = p.document_id
         where p.partner_id = ${partnerId}::uuid and p.document_id = ${documentId}::uuid and d.partner_id = ${partnerId}::uuid`.execute(tx)).rows[0];
      if (!r || !r.s3_key) throw new NotFoundException({ error: 'document_not_found', message: 'This file does not exist or is not in your countries. Upload it again, then attach it.' });
      await sql`select app.audit_business('document_view', null, ${JSON.stringify({ documentId: r.id, partnerDocumentId: r.pd, partnerId, area: 'partner' })}::jsonb)`.execute(tx);
      return this.documents.downloadLink(r.s3_key, r.id, r.content_type);
    });
  }

  /**
   * Attaches an uploaded partner file as the partner's active document of its kind; the active one of the same kind
   * becomes previous, in the same call (app.activate_partner_document).
   */
  addDocument(ctx: RequestCtx, id: string, input: PartnerDocumentInput): Promise<PartnerDocumentRow> {
    return withTx(ctx, async (tx) => {
      if (!(await sql`select 1 from partners where id = ${id}::uuid`.execute(tx)).rows.length) throw partnerNotFound();
      const d = (await sql<{ status: string; owned: boolean; partner_type: boolean }>`
        select d.status, (d.partner_id = ${id}::uuid) as owned,
               (t.name_en in ('MOU', 'Partner Legal Document') or exists (select 1 from upload_field_defaults f
                  where f.document_type_id = t.id and f.field in ('partner_mou', 'partner_legal'))) as partner_type
          from documents d join document_types t on t.id = d.document_type_id
         where d.id = ${input.documentId}::uuid`.execute(tx)).rows[0];
      if (!d) throw new NotFoundException({ error: 'document_not_found', message: 'This file does not exist or is not in your countries. Upload it again, then attach it.' });
      if (!d.owned) {
        throw new DistributionError('partner_document_not_owned', 'This file does not belong to this partner (it may be a household or distribution file). Upload it again from the partner page, then attach it.');
      }
      if (!d.partner_type) {
        throw new DistributionError('partner_document_type', 'This file is not a partner document type. Choose one of the partner document types and upload again.');
      }
      if (d.status !== 'uploaded') {
        throw new ConflictException({ error: 'document_not_uploaded', message: 'This file has not finished uploading. Finish the upload, then attach it.' });
      }
      const created = (await sql<{ id: string }>`select app.activate_partner_document(${id}::uuid, ${input.docType}, ${input.documentId}::uuid, ${input.signedOn ?? null}::date) as id`.execute(tx)).rows[0]!.id;
      const row = (await sql<{ id: string; doc_type: string; document_id: string; signed_on: string | null; state: 'active' | 'previous'; created_at: Date }>`
        select id, doc_type, document_id, to_char(signed_on, 'YYYY-MM-DD') as signed_on, state, created_at from partner_documents where id = ${created}::uuid`.execute(tx)).rows[0]!;
      return { id: row.id, docType: row.doc_type, documentId: row.document_id, signedOn: row.signed_on, state: row.state, createdAt: row.created_at.toISOString() };
    });
  }

  /**
   * The Partnership snapshot: programs, and per closed distribution the families and people this partner covered and the USD
   * value, all from the allocations stored at close (the run the distribution closed on) and the USD value stored on each event.
   * A reversed collection drops out. Only the countries of the caller are visible (RLS), like every distribution.
   */
  async snapshot(ctx: RequestCtx, id: string): Promise<PartnerSnapshot> {
    const d = await this.get(ctx, id);
    return withTx(ctx, async (tx) => {
      const rows = (await sql<{ id: string; ref_code: string; date: string; families: string; people: string; usd: string }>`
        select d.id, d.ref_code, to_char(d.date, 'YYYY-MM-DD') as date, count(distinct a.household_id)::text as families,
               count(distinct e.person_id)::text as people, coalesce(sum(e.usd_amount_minor), 0)::text as usd
          from distribution_allocations a
          join distribution_funding f on f.id = a.funding_id
          join distributions d on d.id = a.distribution_id and d.status = 'closed' and a.run_no = d.allocation_run
          join assistance_events e on e.id = a.event_id and e.status = 'recorded'
         where f.partner_id = ${id}::uuid
         group by d.id, d.ref_code, d.date order by d.date desc, d.ref_code`.execute(tx)).rows;
      const totals = (await sql<{ families: string; people: string }>`
        select count(distinct a.household_id)::text as families, count(distinct e.person_id)::text as people
          from distribution_allocations a
          join distribution_funding f on f.id = a.funding_id
          join distributions d on d.id = a.distribution_id and d.status = 'closed' and a.run_no = d.allocation_run
          join assistance_events e on e.id = a.event_id and e.status = 'recorded'
         where f.partner_id = ${id}::uuid`.execute(tx)).rows[0]!;
      const usd = rows.reduce((s2, r) => s2 + BigInt(r.usd), 0n);
      return {
        programs: d.programs,
        distributions: rows.map((r) => ({ id: r.id, reference: r.ref_code, date: r.date, families: Number(r.families), people: Number(r.people), usdTotal: r.usd })),
        families: Number(totals.families), people: Number(totals.people), usdTotal: usd.toString(),
      };
    });
  }

  /** Replaces the partners that fund a program (the Funded by list). */
  setProgramPartners(ctx: RequestCtx, programId: string, partnerIds: string[]): Promise<{ partnerIds: string[] }> {
    return withTx(ctx, async (tx) => {
      if (!(await sql`select 1 from programs where id = ${programId}::uuid`.execute(tx)).rows.length) throw programNotFound(programId);
      const found = (await sql<{ id: string }>`select id from partners where id = any (${partnerIds}::uuid[])`.execute(tx)).rows.map((r) => r.id);
      const missing = partnerIds.filter((p) => !found.includes(p));
      if (missing.length > 0) {
        throw new NotFoundException({ error: 'partner_not_found', partnerIds: missing, message: 'One of these partners does not exist. Reload the partner list and choose again.' });
      }
      await sql`delete from program_partners where program_id = ${programId}::uuid and not (partner_id = any (${partnerIds}::uuid[]))`.execute(tx);
      if (partnerIds.length > 0) {
        await sql`insert into program_partners (program_id, partner_id, created_by)
          select ${programId}::uuid, p, ${ctx.userId}::uuid from unnest(${partnerIds}::uuid[]) as p
          on conflict (program_id, partner_id) do nothing`.execute(tx);
      }
      return { partnerIds: [...partnerIds].sort() };
    });
  }
}
