import { createHash, randomUUID } from 'node:crypto';
import { ConflictException, Inject, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { sql, type Kysely } from 'kysely';
import type { ImportMapping } from '@bms/shared';
import type { DB } from '../../platform/db';
import { ID_NUMBERS, type IdNumbers } from '../../platform/id-number';
import { withTx, type RequestCtx } from '../../platform/tx';
import { NotifyService } from '../notify/notify.service';
import { ImportFileError, parseImport, type ParsedFields } from './import-parse';

const ID_TYPE = 'national_id';
const CHUNK = 500;
const MAX_MATCHES_PER_ROW = 5;
const SEAL_CONCURRENCY = 20;

export type ImportMatchedOn = 'id' | 'phone' | 'name_dob';
export interface ImportDuplicate {
  row: number;
  matchedOn: ImportMatchedOn;
  /** The existing household the row matches. */
  householdId?: string;
  /** That household's reference code; absent while it is still pending (codes are assigned on approval). */
  refCode?: string;
  /** The earlier row of the same file the row repeats. */
  otherRow?: number;
}
export interface ImportReport {
  /** Rows that would be imported as they are. */
  ok: number;
  errors: Array<{ row: number; messages: string[] }>;
  duplicates: ImportDuplicate[];
}
export interface ImportProgress {
  total: number;
  ok: number;
  error: number;
  duplicate: number;
  skipped: number;
  imported: number;
}
export interface ImportView {
  id: string;
  fileName: string;
  status: 'uploaded' | 'validated' | 'committed' | 'failed';
  rowCount: number;
  /** True once POST commit has queued the job (it may still be running). */
  commitRequested: boolean;
  summary: Record<string, unknown> | null;
  progress: ImportProgress;
  report: ImportReport;
  createdAt: string;
}

interface BatchRow {
  id: string;
  country_id: string;
  file_name: string;
  status: ImportView['status'];
  row_count: number;
  summary: Record<string, unknown> | null;
  commit_requested_at: Date | null;
  created_at: Date;
}
interface RowRecord {
  id: string;
  row_number: number;
  household_key: string;
  raw: ParsedFields;
  parse_messages: string[];
  hmac: string | null;
}

const DUP = 'duplicate:';

@Injectable()
export class ImportService {
  constructor(
    @Inject(ID_NUMBERS) private readonly ids: IdNumbers,
    @Inject(NotifyService) private readonly notify: NotifyService,
  ) {}

  /**
   * Parses the CSV, seals every ID number (the plain value goes no further than this method) and stores the parsed rows.
   * Writes only import_batches and import_rows.
   */
  async create(ctx: RequestCtx, countryId: string, csv: Buffer, fileName: string, mapping: ImportMapping): Promise<ImportView> {
    const phoneCode = await withTx(ctx, async (tx) => (await sql<{ phone_code: string }>`select phone_code from countries where id = ${countryId}::uuid`.execute(tx)).rows[0]?.phone_code);
    let parsed;
    try {
      parsed = parseImport(csv, mapping, { phoneCode });
    } catch (e) {
      if (e instanceof ImportFileError) throw new UnprocessableEntityException({ error: e.code, ...(e.detail ? { detail: e.detail } : {}) });
      throw e;
    }

    // Each row's person id is chosen now, so the sealed ID is bound to it (AAD `person:<uuid>:national_id`) and the worker can copy it as is.
    // at most SEAL_CONCURRENCY seals in flight at a time (a 5,000-row file must not fire 5,000 KMS calls at once if the data key is not cached)
    const sealed: Array<{ personId: string; enc: string | null; last4: string | null; hmac: string | null }> = [];
    for (let at = 0; at < parsed.length; at += SEAL_CONCURRENCY) {
      sealed.push(
        ...(await Promise.all(
          parsed.slice(at, at + SEAL_CONCURRENCY).map(async (r) => {
            const personId = randomUUID();
            if (!r.idNumber) return { personId, enc: null, last4: null, hmac: null };
            const s = await this.ids.seal(r.idNumber, `person:${personId}:${ID_TYPE}`);
            return { personId, enc: s.enc.toString('hex'), last4: s.last4, hmac: s.hmac.toString('hex') };
          }),
        )),
      );
    }

    return withTx(ctx, async (tx) => {
      const b = await sql<{ id: string }>`
        insert into import_batches (country_id, file_name, sha256, mapping, status, row_count)
        values (${countryId}::uuid, ${fileName}, ${createHash('sha256').update(csv).digest('hex')}, ${JSON.stringify(mapping)}::jsonb, 'uploaded', ${parsed.length})
        returning id`.execute(tx);
      const batchId = b.rows[0]!.id;
      for (let at = 0; at < parsed.length; at += CHUNK) {
        const part = parsed.slice(at, at + CHUNK);
        const sl = sealed.slice(at, at + CHUNK);
        await sql`
          insert into import_rows (batch_id, country_id, row_number, household_key, raw, status, messages, parse_messages, person_id, id_enc, id_last4, id_hmac)
          select ${batchId}::uuid, ${countryId}::uuid, t.n, t.k, t.raw::jsonb, t.st,
                 array(select jsonb_array_elements_text(t.pm::jsonb)), array(select jsonb_array_elements_text(t.pm::jsonb)),
                 t.pid, decode(t.enc, 'hex'), t.l4, decode(t.hm, 'hex')
          from unnest(${part.map((r) => r.row)}::int[], ${part.map((r) => r.fields.householdKey)}::text[], ${part.map((r) => JSON.stringify(r.fields))}::text[],
                      ${part.map((r) => (r.errors.length ? 'error' : 'ok'))}::text[], ${part.map((r) => JSON.stringify(r.errors))}::text[], ${sl.map((s) => s.personId)}::uuid[],
                      ${sl.map((s) => s.enc)}::text[], ${sl.map((s) => s.last4)}::text[], ${sl.map((s) => s.hmac)}::text[])
               as t (n, k, raw, st, pm, pid, enc, l4, hm)`.execute(tx);
      }
      return this.view(tx, countryId, batchId);
    });
  }

  /**
   * The dry run: checks program codes and finds duplicates (by id_hmac across every country of the session, by phone and by
   * normalized name + date of birth within the import country, each against existing people and within the file) and records the
   * result on the batch's rows. Writes nothing outside import_*. May be repeated until the batch is committed.
   */
  async validate(ctx: RequestCtx, countryId: string, id: string): Promise<ImportView> {
    return withTx(ctx, async (tx) => {
      const batch = await this.lock(tx, countryId, id);
      if (batch.commit_requested_at || batch.status === 'committed') throw new ConflictException({ error: 'already_committed' });
      const rows = (
        await sql<RowRecord>`
          select id, row_number, household_key, raw, parse_messages, encode(id_hmac, 'hex') as hmac
          from import_rows where batch_id = ${id}::uuid order by row_number`.execute(tx)
      ).rows;

      const messages = rows.map((r) => [...r.parse_messages]);
      const dups = rows.map(() => [] as string[]);

      // program codes: active and offered in this country
      const codes = [...new Set(rows.flatMap((r) => r.raw.programCodes.map((c) => c.toLowerCase())))];
      if (codes.length) {
        const known = new Set(
          (
            await sql<{ code: string }>`
              select lower(p.code) as code from programs p join program_countries pc on pc.program_id = p.id and pc.country_id = ${countryId}::uuid
              where p.active and lower(p.code) = any (${codes}::text[])`.execute(tx)
          ).rows.map((x) => x.code),
        );
        rows.forEach((r, i) => {
          for (const c of r.raw.programCodes) if (!known.has(c.toLowerCase())) messages[i]!.push(`program_unknown:${c}`);
        });
      }

      // Name+dob duplicates compare the normalized Arabic and English names separately (exact, never a prefix): a row matches a
      // person when either name is equal, so ar+en rows match Arabic-only or English-only people and the reverse (RF1).
      const normRows = (
        await sql<{ n: number; norm_ar: string | null; norm_en: string | null }>`
          select t.n, nullif(app.normalize_name(t.ar), '') as norm_ar, nullif(app.normalize_name(t.en), '') as norm_en
          from unnest(${rows.map((r) => r.row_number)}::int[], ${rows.map((r) => r.raw.nameAr ?? '')}::text[], ${rows.map((r) => r.raw.nameEn ?? '')}::text[]) as t (n, ar, en)`.execute(tx)
      ).rows;
      const normAr = new Map(normRows.map((x) => [x.n, x.norm_ar]));
      const normEn = new Map(normRows.map((x) => [x.n, x.norm_en]));

      // within the file: a repeat of an earlier row. A phone shared inside one household is a family phone, not a duplicate.
      const firstById = new Map<string, number>();
      const firstByNameDob = new Map<string, number>();
      const firstByPhone = new Map<string, { row: number; key: string }>();
      rows.forEach((r, i) => {
        const add = (on: ImportMatchedOn, other: number) => dups[i]!.push(`${DUP}${on}:row:${other}`);
        if (r.hmac) {
          const seen = firstById.get(r.hmac);
          if (seen === undefined) firstById.set(r.hmac, r.row_number);
          else add('id', seen);
        }
        if (r.raw.phone) {
          const seen = firstByPhone.get(r.raw.phone);
          if (seen === undefined) firstByPhone.set(r.raw.phone, { row: r.row_number, key: r.household_key });
          else if (seen.key !== r.household_key) add('phone', seen.row);
        }
        if (r.raw.dob) {
          let flagged = false;
          for (const k of [normAr.get(r.row_number) ? `${normAr.get(r.row_number)}|${r.raw.dob}` : null,
                           normEn.get(r.row_number) ? `${normEn.get(r.row_number)}|${r.raw.dob}` : null]) {
            if (!k) continue;
            const seen = firstByNameDob.get(k);
            if (seen === undefined) firstByNameDob.set(k, r.row_number);
            else if (!flagged && seen !== r.row_number) { add('name_dob', seen); flagged = true; }
          }
        }
      });

      // against existing people. RLS bounds persons to the session's countries: id_hmac matches in all of them, the rest only in `countryId`.
      const existing = await sql<{ n: number; matched_on: ImportMatchedOn; household_id: string; ref_code: string | null }>`
        with q as (
          select * from unnest(${rows.map((r) => r.row_number)}::int[], ${rows.map((r) => r.hmac)}::text[], ${rows.map((r) => r.raw.phone ?? null)}::text[],
                               ${rows.map((r) => normAr.get(r.row_number) ?? null)}::text[], ${rows.map((r) => r.raw.dob ?? null)}::text[],
                               ${rows.map((r) => normEn.get(r.row_number) ?? null)}::text[]) as q (n, hmac, phone, name_ar, dob, name_en)
        )
        select m.n, m.matched_on, m.household_id, h.ref_code from (
          select q.n, 'id' as matched_on, p.household_id, p.created_at, p.id from q join persons p on p.id_hmac = decode(q.hmac, 'hex') where q.hmac is not null
          union all
          select q.n, 'phone', p.household_id, p.created_at, p.id
          from q join phone_numbers ph on ph.e164 = q.phone
            join person_contacts c on c.phone_number_id = ph.id and c.country_id = ${countryId}::uuid
            join persons p on p.id = c.person_id and p.country_id = ${countryId}::uuid
          where q.phone is not null
          union all
          select q.n, 'name_dob', p.household_id, p.created_at, p.id
          from q join persons p on p.country_id = ${countryId}::uuid and p.dob = q.dob::date
            -- each name exactly, either column (a Latin name typed in the Arabic column still matches); never a prefix
            and (q.name_ar in (app.normalize_name(p.name_ar), app.normalize_name(p.name_en))
                 or q.name_en in (app.normalize_name(p.name_ar), app.normalize_name(p.name_en)))
          where q.dob is not null and (q.name_ar is not null or q.name_en is not null)
        ) m join households h on h.id = m.household_id order by m.n, m.matched_on, m.created_at, m.id`.execute(tx);
      const byRow = new Map(rows.map((r, i) => [r.row_number, i]));
      const seen = new Set<string>();
      const perRow = new Map<number, number>();
      for (const m of existing.rows) {
        const key = `${m.n}:${m.matched_on}:${m.household_id}`;
        if (seen.has(key)) continue;
        seen.add(key);
        if ((perRow.get(m.n) ?? 0) >= MAX_MATCHES_PER_ROW) continue;
        perRow.set(m.n, (perRow.get(m.n) ?? 0) + 1);
        dups[byRow.get(m.n)!]!.push(`${DUP}${m.matched_on}:household:${m.household_id}${m.ref_code ? `:${m.ref_code}` : ''}`);
      }

      const status = rows.map((_, i) => (messages[i]!.length ? 'error' : dups[i]!.length ? 'duplicate' : 'ok'));
      const all = rows.map((_, i) => [...messages[i]!, ...dups[i]!]);
      for (let at = 0; at < rows.length; at += CHUNK) {
        const ix = rows.slice(at, at + CHUNK).map((_, k) => at + k);
        await sql`
          update import_rows r set status = t.st, messages = array(select jsonb_array_elements_text(t.m::jsonb))
          from unnest(${ix.map((i) => rows[i]!.id)}::uuid[], ${ix.map((i) => status[i]!)}::text[], ${ix.map((i) => JSON.stringify(all[i]))}::text[]) as t (id, st, m)
          where r.id = t.id`.execute(tx);
      }
      const summary = { ok: status.filter((s) => s === 'ok').length, errors: status.filter((s) => s === 'error').length, duplicates: status.filter((s) => s === 'duplicate').length, validatedAt: new Date().toISOString() };
      await sql`update import_batches set status = 'validated', summary = ${JSON.stringify(summary)}::jsonb, updated_at = now() where id = ${id}::uuid`.execute(tx);
      return this.view(tx, countryId, id);
    });
  }

  /**
   * Queues the commit job once. A repeat while it is queued, running or done changes nothing (and an @Idempotent replay never gets here);
   * a failed batch can be committed again. The job itself is idempotent too: it works row by row, in chunked transactions.
   */
  async commit(ctx: RequestCtx, countryId: string, id: string): Promise<ImportView> {
    return withTx(ctx, async (tx) => {
      const batch = await this.lock(tx, countryId, id);
      if (batch.status === 'committed' || (batch.status === 'validated' && batch.commit_requested_at)) return this.view(tx, countryId, id);
      if (batch.status !== 'validated' && batch.status !== 'failed') throw new ConflictException({ error: 'not_validated' });
      await this.recheckIds(tx, id);
      await sql`
        update import_batches set status = 'validated', commit_requested_at = now(), commit_requested_by = ${ctx.userId}::uuid, updated_at = now()
        where id = ${id}::uuid`.execute(tx);
      await this.notify.queueImportCommit(tx, { batchId: id });
      await sql`select app.audit_business('import_commit', null, ${JSON.stringify({ countryId, batchId: id })}::jsonb)`.execute(tx);
      return this.view(tx, countryId, id);
    });
  }

  async get(ctx: RequestCtx, countryId: string, id: string): Promise<ImportView> {
    return withTx(ctx, async (tx) => {
      await this.lock(tx, countryId, id, false);
      return this.view(tx, countryId, id);
    });
  }

  // ---- internals

  /**
   * The dry run is advisory, so at commit the id_hmac check runs again, here under the committer's RLS (every country they hold):
   * a row that now matches an existing person becomes `duplicate`, and unless includeDuplicates is set its household is skipped.
   * The worker repeats the check for the batch's country (`duplicate_at_commit`) right before it creates anything.
   */
  private async recheckIds(tx: Kysely<DB>, id: string): Promise<void> {
    await sql`
      with hit as (
        select r.id, (array_agg(p.household_id order by p.created_at, p.id))[1] as household_id,
               (array_agg(h.ref_code order by p.created_at, p.id))[1] as ref_code
        from import_rows r join persons p on p.id_hmac = r.id_hmac join households h on h.id = p.household_id
        where r.batch_id = ${id}::uuid and r.status = 'ok' and r.id_hmac is not null
        group by r.id
      )
      update import_rows r set status = 'duplicate', messages = r.messages || array['duplicate:id:household:' || hit.household_id::text || coalesce(':' || hit.ref_code, '')]
      from hit where r.id = hit.id`.execute(tx);
  }

  private async lock(tx: Kysely<DB>, countryId: string, id: string, forUpdate = true): Promise<BatchRow> {
    const r = await sql<BatchRow>`
      select id, country_id, file_name, status, row_count, summary, commit_requested_at, created_at
      from import_batches where id = ${id}::uuid and country_id = ${countryId}::uuid ${forUpdate ? sql`for update` : sql``}`.execute(tx);
    if (!r.rows[0]) throw new NotFoundException('import not found');
    return r.rows[0];
  }

  private async view(tx: Kysely<DB>, countryId: string, id: string): Promise<ImportView> {
    const b = await this.lock(tx, countryId, id, false);
    const rows = await sql<{ row_number: number; status: keyof Omit<ImportProgress, 'total'>; messages: string[] }>`
      select row_number, status, messages from import_rows where batch_id = ${id}::uuid order by row_number`.execute(tx);
    const progress: ImportProgress = { total: rows.rows.length, ok: 0, error: 0, duplicate: 0, skipped: 0, imported: 0 };
    const report: ImportReport = { ok: 0, errors: [], duplicates: [] };
    for (const r of rows.rows) {
      progress[r.status] += 1;
      if (r.status === 'ok') report.ok += 1;
      const errs: string[] = [];
      for (const m of r.messages) {
        if (!m.startsWith(DUP)) {
          errs.push(m);
          continue;
        }
        const [, on, kind, ref, refCode] = m.split(':') as [string, ImportMatchedOn, 'household' | 'row', string, string | undefined];
        report.duplicates.push({ row: r.row_number, matchedOn: on, ...(kind === 'household' ? { householdId: ref, ...(refCode ? { refCode } : {}) } : { otherRow: Number(ref) }) });
      }
      if (r.status === 'error') report.errors.push({ row: r.row_number, messages: errs });
    }
    return {
      id: b.id,
      fileName: b.file_name,
      status: b.status,
      rowCount: b.row_count,
      commitRequested: b.commit_requested_at !== null,
      summary: b.summary,
      progress,
      report,
      createdAt: b.created_at.toISOString(),
    };
  }
}
