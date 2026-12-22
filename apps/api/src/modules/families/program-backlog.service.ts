import { Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import type { BacklogFamily, PageQuery, ProgramBacklog, ProgramMatch } from '@bms/shared';
import { decodeKeyCursor, toKeyPage } from '../../platform/pagination';
import { withTx, type RequestCtx } from '../../platform/tx';
import { programMatches } from './program-matches';

interface FamilyRow { id: string; stamp: string; ref_code: string | null; head_ar: string | null; head_en: string | null; people: number; programs: ProgramMatch[] }

/**
 * The backlog of one country: approved families that match a program they are not in. It is a list to work through, never a queue: it
 * opens no review item, adds to no count and notifies nobody. The oldest family comes first.
 */
@Injectable()
export class ProgramBacklogService {
  async list(ctx: RequestCtx, countryId: string, programId: string | undefined, page: PageQuery & { cursor?: string }): Promise<ProgramBacklog> {
    const after = decodeKeyCursor(page.cursor, 1);
    return withTx(ctx, async (tx) => {
      const matches = sql`m as materialized (select * from (${programMatches(sql`s.country_id = ${countryId}::uuid`)}) x where not x.not_now)`;
      const rows = (await sql<FamilyRow>`
        with ${matches}
        select h.id, h.created_at::text as stamp, h.ref_code, hd.name_ar as head_ar, hd.name_en as head_en,
               (select count(*)::int from persons p where p.household_id = h.id and not p.deceased) as people,
               (select jsonb_agg(jsonb_build_object('id', m.program_id, 'nameEn', m.name_en, 'nameAr', m.name_ar, 'inReview', m.in_review) order by m.name_en, m.program_id)
                  from m where m.household_id = h.id) as programs
        from households h
        left join lateral (select p.name_ar, p.name_en from persons p
                            where p.household_id = h.id and p.country_id = h.country_id and p.role_in_household = 'head'
                            order by p.created_at, p.id limit 1) hd on true
        where h.id in (select m.household_id from m where ${programId ?? null}::uuid is null or m.program_id = ${programId ?? null}::uuid)
          and ${after ? sql`(h.created_at, h.id) > (${after.values[0]}::timestamptz, ${after.id}::uuid)` : sql`true`}
        order by h.created_at, h.id limit ${page.limit + 1}`.execute(tx)).rows;
      const programs = (await sql<{ id: string; nameEn: string; nameAr: string; families: number }>`
        with ${matches}
        select m.program_id as id, m.name_en as "nameEn", m.name_ar as "nameAr", count(*)::int as families from m group by 1, 2, 3 order by m.name_en, m.program_id`.execute(tx)).rows;
      const families = (await sql<{ n: number }>`with ${matches} select count(distinct m.household_id)::int as n from m`.execute(tx)).rows[0]!.n;
      const out = toKeyPage(rows, page, (r) => [r.stamp]);
      const items: BacklogFamily[] = out.items.map((r) => ({
        householdId: r.id, refCode: r.ref_code, head: r.head_ar !== null || r.head_en !== null ? { nameAr: r.head_ar, nameEn: r.head_en } : null, people: r.people, programs: r.programs,
      }));
      return { items, nextCursor: out.nextCursor, families, programs };
    });
  }
}
