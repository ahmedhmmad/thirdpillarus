import { ConflictException, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { sql } from 'kysely';
import type { AssignCaseWorkerInput, CaseWorkerOption } from '@bms/shared';
import { withTx, type RequestCtx } from '../../platform/tx';
import { staffWith } from '../identity/staff-with';

const changedMeanwhile = (count: number) => new ConflictException({
  error: 'case_worker_changed',
  message: `Someone else changed the case worker meanwhile (families: ${count}), so nothing was saved. Reload and try again.`,
  params: { count },
});

/**
 * Who follows a family up (households.case_worker_id; null = nobody). It limits nobody's view of the family, and it never touches
 * created_by, which decides who may not approve the family (own_intake).
 */
@Injectable()
export class CaseWorkersService {
  /** Staff who can follow families up in one of the countries, and everyone still holding some there, so a leaver's families stay findable. */
  options(ctx: RequestCtx, countryIds: string[]): Promise<CaseWorkerOption[]> {
    return withTx(ctx, async (tx) => {
      const out = new Map<string, CaseWorkerOption>();
      for (const c of countryIds) for (const s of await staffWith(tx, c, 'records_edit')) out.set(s.id, { ...s, families: 0, eligible: true });
      const holders = (await sql<{ id: string; name_en: string; name_ar: string | null; families: number }>`
        select u.id, u.name_en, u.name_ar, n.families
        from (select case_worker_id, count(*)::int as families from households
              where country_id = any (${countryIds}::uuid[]) and case_worker_id is not null group by case_worker_id) n
        join users u on u.id = n.case_worker_id`.execute(tx)).rows;
      for (const h of holders) out.set(h.id, { id: h.id, nameEn: h.name_en, nameAr: h.name_ar, families: h.families, eligible: out.has(h.id) });
      return [...out.values()].sort((a, b) => a.nameEn.localeCompare(b.nameEn) || a.id.localeCompare(b.id));
    });
  }

  /** Gives families of the country to a case worker, all or none: a family that changed hands since the sender looked refuses the whole request. */
  assign(ctx: RequestCtx, countryId: string, input: AssignCaseWorkerInput, lang: 'en' | 'ar'): Promise<{ changed: number }> {
    const to = input.caseWorkerId?.toLowerCase() ?? null;
    return withTx(ctx, async (tx) => {
      if (to) {
        // held to commit, so a deactivation at the same moment waits and then counts these families
        const u = (await sql<{ name_en: string; name_ar: string | null }>`select name_en, name_ar from users where id = ${to}::uuid for share`.execute(tx)).rows[0];
        if (!u) throw new NotFoundException({ error: 'user_not_found', message: 'No user with this id exists.' });
        if (!(await staffWith(tx, countryId, 'records_edit')).some((s) => s.id === to)) {
          const name = lang === 'ar' ? u.name_ar ?? u.name_en : u.name_en;
          throw new UnprocessableEntityException({
            error: 'case_worker_not_eligible',
            message: `${name} cannot follow up families here: the account is closed, or it lacks permission to edit family records in this country. Choose someone else, or ask a System Admin to give the permission.`,
            params: { name },
          });
        }
      }
      // no key update: a link or note written to the family meanwhile (it only references the row) need not wait
      const lock = async (which: ReturnType<typeof sql>) => (await sql<{ id: string; case_worker_id: string | null }>`
        select id, case_worker_id from households where country_id = ${countryId}::uuid and ${which} order by id for no key update`.execute(tx)).rows;
      let rows: Array<{ id: string; case_worker_id: string | null }>;
      if ('families' in input) {
        const from = new Map(input.families.map((f) => [f.id.toLowerCase(), f.from?.toLowerCase() ?? null]));
        rows = await lock(sql`id = any (${[...from.keys()]}::uuid[])`);
        if (rows.length !== from.size) {
          throw new NotFoundException({ error: 'families_not_found', message: 'Some of these families are not in this country, so nothing was changed. Reload the list and choose again.', params: {} });
        }
        // already with the person chosen: the same request sent again after its answer was lost, so nothing to refuse
        const moved = rows.filter((r) => r.case_worker_id !== to && r.case_worker_id !== from.get(r.id)).length;
        if (moved) throw changedMeanwhile(moved);
      } else {
        rows = await lock(input.allOf === null ? sql`case_worker_id is null` : sql`case_worker_id = ${input.allOf}::uuid`);
        if (rows.length !== input.expected) throw changedMeanwhile(Math.abs(rows.length - input.expected));
      }
      const ids = rows.filter((r) => r.case_worker_id !== to).map((r) => r.id);
      if (ids.length === 0) return { changed: 0 };
      await sql`update households set case_worker_id = ${to}::uuid where country_id = ${countryId}::uuid and id = any (${ids}::uuid[])`.execute(tx);
      // a waiting same-home visit belongs to the newer family's case worker (HomeMatchesService.act)
      await sql`
        update home_match_reviews m set assigned_to = ${to}::uuid, updated_at = now()
        where m.status = 'visit' and m.country_id = ${countryId}::uuid
          and (select h.id from households h where h.id in (m.household_a, m.household_b) order by h.created_at desc, h.id desc limit 1) = any (${ids}::uuid[])`.execute(tx);
      await sql`select app.audit_business('case_worker_changed', null, ${JSON.stringify({ countryId, to, changed: ids.length, householdIds: ids })}::jsonb)`.execute(tx);
      return { changed: ids.length };
    });
  }
}
