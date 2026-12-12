import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { sql } from 'kysely';
import type { CreateProgramInput, Page, PageQuery } from '@bms/shared';
import { pgCode } from '../../platform/errors';
import { decodeCursor, toPage } from '../../platform/pagination';
import { withTx, type RequestCtx } from '../../platform/tx';

export interface ProgramRow { id: string; code: string; nameAr: string; nameEn: string; active: boolean; countryIds?: string[] }
interface Raw { id: string; code: string; name_ar: string; name_en: string; active: boolean }
const toProgram = (r: Raw): ProgramRow => ({ id: r.id, code: r.code, nameAr: r.name_ar, nameEn: r.name_en, active: r.active });

@Injectable()
export class ProgramsService {
  list(ctx: RequestCtx, q: PageQuery & { cursor?: string }): Promise<Page<ProgramRow>> {
    const after = decodeCursor(q.cursor);
    // Without `programs` the reader holds approve_applications: only active programs offered in those countries.
    const all = (ctx.programsCountryIds?.length ?? 0) > 0;
    const scope = ctx.approveCountryIds ?? [];
    return withTx(ctx, async (tx) => {
      const rows = (await sql<Raw>`select id, code, name_ar, name_en, active from programs p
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
        toProgram((await sql<Raw>`insert into programs (code, name_ar, name_en, active, created_by)
          values (${input.code}, ${input.nameAr}, ${input.nameEn}, ${input.active}, ${ctx.userId})
          returning id, code, name_ar, name_en, active`.execute(tx)).rows[0]!));
    } catch (e) {
      if (pgCode(e) === '23505') throw new ConflictException('a program with this code already exists');
      throw e;
    }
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
