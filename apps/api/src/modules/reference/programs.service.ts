import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { sql, type Kysely } from 'kysely';
import type { DB } from '../../platform/db';
import { normalizePhone, type CreateProgramInput, type Page, type PageQuery, type PatchProgramInput, type ProgramActiveCounts, type ProgramMember, type ProgramMemberStatus, type ProgramMembersQuery, type ProgramMembersView } from '@bms/shared';
import { refuseLockedExport } from '../../platform/country-ids';
import { csvCell, csvDocument } from '../../platform/csv';
import { pgCode } from '../../platform/errors';
import { decodeCursor, toPage } from '../../platform/pagination';
import { withTx, type RequestCtx } from '../../platform/tx';

/** `oneOff`: one-time aid, listed in Log assistance's One-off mode and exempt from the enrollment check (plan call 4). */
export interface ProgramRow { id: string; code: string; nameAr: string; nameEn: string; active: boolean; oneOff: boolean; chooseChildren: boolean; extraCashDetails: boolean; countryIds?: string[] }
interface Raw { id: string; code: string; name_ar: string; name_en: string; active: boolean; one_off: boolean; choose_children: boolean; extra_cash_details: boolean }
const toProgram = (r: Raw): ProgramRow => ({ id: r.id, code: r.code, nameAr: r.name_ar, nameEn: r.name_en, active: r.active, oneOff: r.one_off, chooseChildren: r.choose_children, extraCashDetails: r.extra_cash_details });

const programNotFound = (programId: string) => new NotFoundException({
  error: 'program_not_found', programId,
  message: 'This program does not exist. Reload the program list; it may have been removed.',
});

export type MembersLang = 'en' | 'ar';
const CSV_HEADERS: Record<MembersLang, string[]> = {
  en: ['Name', 'Family ID', 'Covers', 'Status', 'Enrolled', 'Last aid', 'Case worker'],
  ar: ['الاسم', 'رقم العائلة', 'عدد الأفراد', 'الحالة', 'تاريخ التسجيل', 'آخر مساعدة', 'مسؤول الحالة'],
};
const CSV_STATUS: Record<MembersLang, Record<ProgramMemberStatus, string>> = {
  en: { active: 'Active', waiting_list: 'Pending', completed: 'Completed', ended: 'Cancelled' },
  ar: { active: 'نشط', waiting_list: 'قيد الانتظار', completed: 'مكتمل', ended: 'ملغى' },
};

@Injectable()
export class ProgramsService {
  list(ctx: RequestCtx, q: PageQuery & { cursor?: string }): Promise<Page<ProgramRow>> {
    const after = decodeCursor(q.cursor);
    // Without `programs` the reader is read-only (approve_applications, assistance_log or ledger_record_spend):
    // only the active programs offered in those countries.
    const all = (ctx.programsCountryIds?.length ?? 0) > 0;
    const scope = ctx.programReadCountryIds ?? [];
    return withTx(ctx, async (tx) => {
      const rows = (await sql<Raw>`select id, code, name_ar, name_en, active, one_off, choose_children, extra_cash_details from programs p
        where (${after}::uuid is null or id > ${after}::uuid)
          and (${all}::boolean or (p.active and exists (select 1 from program_countries pc where pc.program_id = p.id and pc.country_id = any (${scope}::uuid[]))))
        order by id limit ${q.limit + 1}`.execute(tx)).rows;
      const page = toPage(rows.map(toProgram), q);
      if (page.items.length) {
        const links = await sql<{ program_id: string; country_id: string }>`
          select program_id, country_id from program_countries
          where program_id = any(${page.items.map((p) => p.id)}::uuid[]) and (${all}::boolean or country_id = any (${scope}::uuid[])) order by country_id`.execute(tx);
        for (const p of page.items) p.countryIds = links.rows.filter((l) => l.program_id === p.id).map((l) => l.country_id);
      }
      return page;
    });
  }

  async create(ctx: RequestCtx, input: CreateProgramInput): Promise<ProgramRow> {
    try {
      return await withTx(ctx, async (tx) =>
        toProgram((await sql<Raw>`insert into programs (code, name_ar, name_en, active, one_off, created_by)
          values (${input.code}, ${input.nameAr}, ${input.nameEn}, ${input.active}, ${input.oneOff}, ${ctx.userId})
          returning id, code, name_ar, name_en, active, one_off, choose_children, extra_cash_details`.execute(tx)).rows[0]!));
    } catch (e) {
      if (pgCode(e) === '23505') {
        throw new ConflictException({
          error: 'program_code_exists', code: input.code,
          message: `A program with the code "${input.code}" already exists. Choose a different code for the new program.`,
        });
      }
      throw e;
    }
  }

  /** Marks a program one-time or monthly, and its program fit settings; a field left out is kept (the row audit trigger records the change). */
  patch(ctx: RequestCtx, programId: string, input: PatchProgramInput): Promise<ProgramRow> {
    return withTx(ctx, async (tx) => {
      const r = await sql<Raw>`update programs set one_off = coalesce(${input.oneOff ?? null}::boolean, one_off),
        choose_children = coalesce(${input.chooseChildren ?? null}::boolean, choose_children),
        extra_cash_details = coalesce(${input.extraCashDetails ?? null}::boolean, extra_cash_details) where id = ${programId}::uuid
        returning id, code, name_ar, name_en, active, one_off, choose_children, extra_cash_details`.execute(tx);
      if (!r.rows[0]) throw programNotFound(programId);
      return toProgram(r.rows[0]);
    });
  }

  attachCountry(ctx: RequestCtx, programId: string, countryId: string): Promise<{ ok: true }> {
    return withTx(ctx, async (tx) => {
      if (!(await sql`select 1 from programs where id = ${programId}`.execute(tx)).rows.length) throw new NotFoundException('program not found');
      if (!(await sql`select 1 from countries where id = ${countryId}`.execute(tx)).rows.length) throw new NotFoundException('country not found');
      await sql`insert into program_countries (program_id, country_id, created_by) values (${programId}, ${countryId}, ${ctx.userId})
        on conflict (program_id, country_id) do nothing`.execute(tx);
      return { ok: true } as const;
    });
  }

  /**
   * The households enrolled in a program in one country (one row each: their current enrollment, else the latest), by name.
   * Row security limits the rows to the caller's countries. `lastAidOn` is the latest recorded aid under this program.
   */
  members(ctx: RequestCtx, programId: string, countryId: string, filter: ProgramMembersQuery, lang: MembersLang): Promise<ProgramMembersView> {
    return withTx(ctx, (tx) => this.membersIn(tx, programId, countryId, filter, lang));
  }

  /** Families with an active enrollment in the country, per program. */
  activeCounts(ctx: RequestCtx, countryId: string): Promise<ProgramActiveCounts> {
    return withTx(ctx, async (tx) => {
      const r = await sql<{ program_id: string; n: number }>`select program_id, count(distinct household_id)::int as n from enrollments
        where country_id = ${countryId}::uuid and status = 'active' group by program_id`.execute(tx);
      return { counts: Object.fromEntries(r.rows.map((x) => [x.program_id, x.n])) };
    });
  }

  private async membersIn(tx: Kysely<DB>, programId: string, countryId: string, { status, q }: ProgramMembersQuery, lang: MembersLang): Promise<ProgramMembersView> {
    {
      const p = (await sql<Raw>`select id, code, name_ar, name_en, active, one_off, choose_children, extra_cash_details from programs where id = ${programId}::uuid`.execute(tx)).rows[0];
      if (!p) throw programNotFound(programId);
      const counts = (await sql<ProgramMembersView['counts']>`
        select count(distinct household_id)::int as "all",
               count(distinct household_id) filter (where status = 'active')::int as active,
               count(distinct household_id) filter (where status = 'waiting_list')::int as waiting_list,
               count(distinct household_id) filter (where status = 'completed')::int as completed,
               count(distinct household_id) filter (where status = 'ended')::int as ended
          from enrollments where program_id = ${programId}::uuid and country_id = ${countryId}::uuid`.execute(tx)).rows[0]!;
      const phoneCode = q ? (await sql<{ phone_code: string }>`select phone_code from countries where id = ${countryId}::uuid`.execute(tx)).rows[0]?.phone_code : undefined;
      const phone = q ? normalizePhone(q, phoneCode) : null;
      const match = q
        ? sql`(position(lower(${q}::text) in lower(coalesce(hd.name_ar, ''))) > 0 or position(lower(${q}::text) in lower(coalesce(hd.name_en, ''))) > 0
               or position(upper(${q}::text) in coalesce(h.ref_code, '')) > 0
               or exists (select 1 from persons cp join person_contacts c on c.person_id = cp.id join phone_numbers n on n.id = c.phone_number_id
                           where cp.household_id = h.id and n.e164 = ${phone}::text))`
        : sql`true`;
      const rows = (await sql<{
        household_id: string; ref_code: string | null; name_ar: string | null; name_en: string | null; covers: number; status: ProgramMemberStatus;
        enrolled_on: string; last_aid_on: string | null; case_worker_ar: string | null; case_worker_en: string | null;
      }>`select x.household_id, h.ref_code, hd.name_ar, hd.name_en, x.status, x.enrolled_on,
              (select count(*)::int from persons m where m.household_id = h.id and not m.deceased) as covers,
              (select to_char(max(a.event_date), 'YYYY-MM-DD') from assistance_events a
                where a.household_id = h.id and a.program_id = ${programId}::uuid and a.status = 'recorded' and a.reverses_event_id is null) as last_aid_on,
              u.name_ar as case_worker_ar, u.name_en as case_worker_en
         from (select distinct on (e.household_id) e.household_id, e.status, to_char(e.started_on, 'YYYY-MM-DD') as enrolled_on
                 from enrollments e
                where e.program_id = ${programId}::uuid and e.country_id = ${countryId}::uuid and (${status ?? null}::text is null or e.status = ${status ?? null}::text)
                order by e.household_id, (e.status in ('active', 'waiting_list')) desc, e.started_on desc, e.created_at desc, e.id) x
         join households h on h.id = x.household_id
         left join lateral (select p.name_ar, p.name_en from persons p where p.household_id = h.id and p.role_in_household = 'head'
                             order by p.created_at, p.id limit 1) hd on true
         left join users u on u.id = h.case_worker_id
        where ${match}
        order by coalesce(hd.name_ar, hd.name_en) collate "ar-x-icu", h.id`.execute(tx)).rows;
      const pick = (ar: string | null, en: string | null) => (lang === 'ar' ? ar ?? en : en ?? ar);
      return {
        program: { id: p.id, nameEn: p.name_en, nameAr: p.name_ar, activeCount: counts.active },
        counts,
        rows: rows.map((r): ProgramMember => ({
          householdId: r.household_id, familyId: r.ref_code, name: pick(r.name_ar, r.name_en) ?? '', covers: r.covers, status: r.status,
          enrolledOn: r.enrolled_on, lastAidOn: r.last_aid_on, caseWorker: pick(r.case_worker_ar, r.case_worker_en),
        })),
      };
    }
  }

  /** The members as CSV (BOM, CRLF; headers in `lang`). No phone and no ID numbers. Audited. Names and case workers are untrusted text. */
  async membersCsv(ctx: RequestCtx, programId: string, countryId: string, filter: ProgramMembersQuery, lang: MembersLang): Promise<{ body: string; code: string }> {
    // One transaction: the audited row count is the count of the rows sent.
    const { view, code: prog } = await withTx(ctx, async (tx) => {
      await refuseLockedExport(tx, [countryId], lang);
      const view = await this.membersIn(tx, programId, countryId, filter, lang);
      const code = (await sql<{ code: string }>`select code from programs where id = ${programId}::uuid`.execute(tx)).rows[0]!.code;
      // never the search text: it can be a name or a phone
      await sql`select app.audit_business('program_members_exported', null, ${JSON.stringify({ programId, countryId, status: filter.status ?? null, ...(filter.q ? { q: true } : {}), rows: view.rows.length })}::jsonb)`.execute(tx);
      return { view, code };
    });
    const lines = [CSV_HEADERS[lang].map((x) => csvCell(x)).join(',')];
    for (const r of view.rows) {
      lines.push([
        csvCell(r.name, true), csvCell(r.familyId ?? '', true), String(r.covers), CSV_STATUS[lang][r.status], r.enrolledOn, r.lastAidOn ?? '', csvCell(r.caseWorker ?? '', true),
      ].join(','));
    }
    return { body: csvDocument(lines), code: prog };
  }
}
