import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { sql, type Kysely } from 'kysely';
import { findHomePairs, type HomeMatchReason, type HomeSharesWith, type HomeStrength } from '@bms/shared';
import type { DB } from '../../platform/db';
import { withTx, type RequestCtx } from '../../platform/tx';

export const HOME_MATCH_ACTIONS = ['link', 'visit', 'dismiss', 'undo'] as const;
export type HomeMatchAction = (typeof HOME_MATCH_ACTIONS)[number];
export type HomeMatchStatus = 'open' | 'visit' | 'linked' | 'dismissed';

export interface HomeMatchFamilyDto {
  id: string;
  refCode: string | null;
  headNameAr: string | null;
  headNameEn: string | null;
  address: { governorate?: string; area?: string; details?: string } | null;
  people: number;
  registeredAt: string;
  sharesWith: HomeSharesWith | null;
  caseWorker: string | null;
}
export interface HomeMatchDto {
  id: string;
  strength: HomeStrength;
  reasons: HomeMatchReason[];
  status: HomeMatchStatus;
  assignedTo: string | null;
  /** The visit is assigned to the caller. */
  mine: boolean;
  createdAt: string;
  decidedAt: string | null;
  families: [HomeMatchFamilyDto, HomeMatchFamilyDto];
}
export interface HomeMatchesDto {
  totals: { waiting: number; linkedThisMonth: number; familiesSharing: number };
  items: HomeMatchDto[];
}

const SHARES = new Set(['none', 'related', 'unrelated']);

/**
 * Possible same home (Phase 5b, Task 7). Country staff with `beneficiaries` see the pairs of their own country (RLS); deciding one also
 * needs `records_edit` or `approve_applications` (the controller). Every write is audited by the row triggers on home_match_reviews and household_links.
 */
@Injectable()
export class HomeMatchesService {
  /**
   * The check on intake save: the new households against the others of their country, inside the submit transaction (RLS bounds the read
   * to the session's countries). Shared by every path that saves an address.
   */
  async checkHouseholds(tx: Kysely<DB>, countryId: string, householdIds: string[]): Promise<void> {
    if (householdIds.length === 0) return;
    const rows = await sql<{ id: string; governorate: string | null; area: string | null; details: string | null; shares_with: string | null }>`
      select id, address ->> 'governorate' as governorate, address ->> 'area' as area, address ->> 'details' as details, housing ->> 'sharesWith' as shares_with
      from households where country_id = ${countryId}::uuid and status not in ('draft', 'denied', 'inactive')`.execute(tx);
    const list = rows.rows.map((r) => ({ id: r.id, governorate: r.governorate, area: r.area, details: r.details, sharesWith: SHARES.has(r.shares_with ?? '') ? (r.shares_with as HomeSharesWith) : null }));
    const seen = new Set<string>();
    for (const id of householdIds) {
      for (const p of findHomePairs(list, id)) {
        const k = `${p.a}|${p.b}`;
        if (seen.has(k)) continue;
        seen.add(k);
        await sql`select app.home_match_record(${p.a}::uuid, ${p.b}::uuid, ${p.strength}, ${JSON.stringify(p.reasons)}::jsonb)`.execute(tx);
      }
    }
  }

  async list(ctx: RequestCtx, countryId: string): Promise<HomeMatchesDto> {
    return withTx(ctx, async (tx) => {
      const t = (await sql<{ waiting: number; linked: number; sharing: number }>`
        select (select count(*)::int from home_match_reviews where country_id = ${countryId}::uuid and status in ('open', 'visit')) as waiting,
               (select count(*)::int from home_match_reviews where country_id = ${countryId}::uuid and status = 'linked'
                  and decided_at >= date_trunc('month', now())) as linked,
               (select count(*)::int from households where country_id = ${countryId}::uuid and status not in ('draft', 'denied', 'inactive')
                  and housing ->> 'sharesWith' in ('related', 'unrelated')) as sharing`.execute(tx)).rows[0]!;
      // Open pairs first (High before Medium, oldest first), then this month's decisions, which can still be undone.
      const ids = (await sql<{ id: string }>`
        select id from home_match_reviews
        where country_id = ${countryId}::uuid and (status in ('open', 'visit') or decided_at >= now() - interval '30 days')
        order by (status in ('open', 'visit')) desc, (strength = 'high') desc, created_at, id
        limit 200`.execute(tx)).rows.map((r) => r.id);
      return { totals: { waiting: t.waiting, linkedThisMonth: t.linked, familiesSharing: t.sharing }, items: await this.load(ctx, tx, ids) };
    });
  }

  async act(ctx: RequestCtx, countryId: string, id: string, action: HomeMatchAction): Promise<HomeMatchDto> {
    return withTx(ctx, async (tx) => {
      const r = (await sql<{ id: string; status: HomeMatchStatus; household_a: string; household_b: string }>`
        select id, status, household_a, household_b from home_match_reviews where id = ${id}::uuid and country_id = ${countryId}::uuid for update`.execute(tx)).rows[0];
      if (!r) throw new NotFoundException({ error: 'home_match_not_found' });
      const decided = r.status === 'linked' || r.status === 'dismissed';
      if (action === 'undo') {
        if (r.status === 'open') throw new ConflictException({ error: 'home_match_nothing_to_undo' });
        if (r.status === 'linked') await sql`select app.home_match_unlink(${id}::uuid)`.execute(tx);
        else await sql`update home_match_reviews set status = 'open', assigned_to = null, decided_by = null, decided_at = null, updated_at = now() where id = ${id}::uuid`.execute(tx);
      } else if (decided || (action === 'visit' && r.status === 'visit')) {
        throw new ConflictException({ error: 'home_match_already_decided', status: r.status });
      } else if (action === 'link') {
        const link = (await sql<{ id: string }>`
          insert into household_links (country_id, household_id, linked_household_id, reason)
          values (${countryId}::uuid, ${r.household_b}::uuid, ${r.household_a}::uuid, 'same_home') returning id`.execute(tx)).rows[0]!;
        await sql`update home_match_reviews set status = 'linked', link_id = ${link.id}::uuid, decided_by = ${ctx.userId}::uuid, decided_at = now(), updated_at = now()
                  where id = ${id}::uuid`.execute(tx);
      } else if (action === 'visit') {
        // the case worker of the more recently registered family; both families' case workers see the pair on this screen.
        // for share: a reassignment of that family at the same moment is waited for, not missed (CaseWorkersService.assign)
        await sql`
          update home_match_reviews set status = 'visit', decided_by = ${ctx.userId}::uuid, decided_at = now(), updated_at = now(),
            assigned_to = (select h.case_worker_id from households h where h.id in (${r.household_a}::uuid, ${r.household_b}::uuid)
                           order by h.created_at desc, h.id desc limit 1 for share)
          where id = ${id}::uuid`.execute(tx);
      } else {
        // the hashes of the addresses as they are now: the pair comes back only when one of them changes
        await sql`
          update home_match_reviews m set status = 'dismissed', assigned_to = null, decided_by = ${ctx.userId}::uuid, decided_at = now(), updated_at = now(),
            address_hash_a = (select app.home_address_hash(h.address) from households h where h.id = m.household_a),
            address_hash_b = (select app.home_address_hash(h.address) from households h where h.id = m.household_b)
          where id = ${id}::uuid`.execute(tx);
      }
      return (await this.load(ctx, tx, [id]))[0]!;
    });
  }

  private async load(ctx: RequestCtx, tx: Kysely<DB>, ids: string[]): Promise<HomeMatchDto[]> {
    if (ids.length === 0) return [];
    const rows = await sql<{
      id: string; strength: HomeStrength; reasons: HomeMatchReason[]; status: HomeMatchStatus; assigned_to: string | null; mine: boolean; created_at: Date; decided_at: Date | null;
      families: Array<{ id: string; ref_code: string | null; name_ar: string | null; name_en: string | null; address: HomeMatchFamilyDto['address']; people: number; created_at: string; shares_with: string | null; case_worker: string | null }>;
    }>`
      select m.id, m.strength, m.reasons, m.status, au.name_en as assigned_to, m.assigned_to is not distinct from ${ctx.userId}::uuid as mine, m.created_at, m.decided_at,
        (select json_agg(json_build_object('id', h.id, 'ref_code', h.ref_code, 'name_ar', hd.name_ar, 'name_en', hd.name_en, 'address', h.address,
                  'people', (select count(*) from persons p where p.household_id = h.id and p.country_id = h.country_id and not p.deceased),
                  'created_at', h.created_at, 'shares_with', h.housing ->> 'sharesWith', 'case_worker', cw.name_en) order by h.id)
         from households h
         left join lateral (select p.name_ar, p.name_en from persons p where p.household_id = h.id and p.country_id = h.country_id and p.role_in_household = 'head'
                            order by p.created_at, p.id limit 1) hd on true
         left join users cw on cw.id = h.case_worker_id
         where h.id in (m.household_a, m.household_b)) as families
      from home_match_reviews m
      left join users au on au.id = m.assigned_to
      where m.id = any (${ids}::uuid[])`.execute(tx);
    const byId = new Map(rows.rows.map((r) => [r.id, r]));
    return ids.flatMap((id) => {
      const r = byId.get(id);
      if (!r) return [];
      const fam = r.families.map((f): HomeMatchFamilyDto => ({
        id: f.id, refCode: f.ref_code, headNameAr: f.name_ar, headNameEn: f.name_en, address: f.address, people: Number(f.people),
        registeredAt: new Date(f.created_at).toISOString(), sharesWith: SHARES.has(f.shares_with ?? '') ? (f.shares_with as HomeSharesWith) : null, caseWorker: f.case_worker,
      }));
      return [{ id: r.id, strength: r.strength, reasons: r.reasons, status: r.status, assignedTo: r.assigned_to, mine: r.mine, createdAt: r.created_at.toISOString(), decidedAt: r.decided_at ? r.decided_at.toISOString() : null, families: [fam[0]!, fam[1]!] }];
    });
  }
}
