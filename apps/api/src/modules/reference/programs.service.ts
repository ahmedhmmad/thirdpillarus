import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { sql } from 'kysely';
import type { CreateProgramInput, Page, PageQuery, PatchProgramInput } from '@bms/shared';
import { pgCode } from '../../platform/errors';
import { decodeCursor, toPage } from '../../platform/pagination';
import { withTx, type RequestCtx } from '../../platform/tx';

/** `oneOff`: one-time aid, listed in Log assistance's One-off mode and exempt from the enrollment check (plan call 4). */
export interface ProgramRow { id: string; code: string; nameAr: string; nameEn: string; active: boolean; oneOff: boolean; countryIds?: string[] }
interface Raw { id: string; code: string; name_ar: string; name_en: string; active: boolean; one_off: boolean }
const toProgram = (r: Raw): ProgramRow => ({ id: r.id, code: r.code, nameAr: r.name_ar, nameEn: r.name_en, active: r.active, oneOff: r.one_off });

const programNotFound = (programId: string) => new NotFoundException({
  error: 'program_not_found', programId,
  message: 'This program does not exist. Reload the program list; it may have been removed.',
});

@Injectable()
export class ProgramsService {
  list(ctx: RequestCtx, q: PageQuery & { cursor?: string }): Promise<Page<ProgramRow>> {
    const after = decodeCursor(q.cursor);
    // Without `programs` the reader is read-only (approve_applications, assistance_log or ledger_record_spend):
    // only the active programs offered in those countries.
    const all = (ctx.programsCountryIds?.length ?? 0) > 0;
    const scope = ctx.programReadCountryIds ?? [];
    return withTx(ctx, async (tx) => {
      const rows = (await sql<Raw>`select id, code, name_ar, name_en, active, one_off from programs p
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
          returning id, code, name_ar, name_en, active, one_off`.execute(tx)).rows[0]!));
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

  /** Marks a program one-time or monthly (the row audit trigger records the change). */
  patch(ctx: RequestCtx, programId: string, input: PatchProgramInput): Promise<ProgramRow> {
    return withTx(ctx, async (tx) => {
      const r = await sql<Raw>`update programs set one_off = ${input.oneOff} where id = ${programId}::uuid
        returning id, code, name_ar, name_en, active, one_off`.execute(tx);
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
}
