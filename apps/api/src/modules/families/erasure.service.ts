import { ConflictException, ForbiddenException, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { sql, type Kysely } from 'kysely';
import type { ErasureBlocker, ErasureBlockerCode, ErasureStatus, HouseholdErasure, RequestErasureInput } from '@bms/shared';
import type { DB } from '../../platform/db';
import { householdErased, pgCode } from '../../platform/errors';
import { withTx, type RequestCtx } from '../../platform/tx';

/** Who can settle each blocker, in English; the web shows its own text from the code. */
const WHO: Record<ErasureBlockerCode, string> = {
  held_balance: 'Zakat money is still held for this family. Finance has to spend it or pay it out.',
  held_journal: 'Aid from held zakat waits for a decision. The Country Manager and Finance have to decide it.',
  open_reversal: 'A correction of this family\'s money is open. Its approver has to decide it.',
  event_review: 'A recorded aid still needs review. The Country Manager has to settle it.',
  open_distribution: 'The family is on the list of a distribution that is not over. Take it off the list, or close the distribution.',
  recent_distribution: 'The family was on the list of a distribution in the last 14 days, and phones still hold its name. Nobody has to act: ask again after the date shown.',
};

/** Deleting a family's personal data (plan of 2026-12-25, Part A). The Country Manager asks, alone; the nightly job does it 7 days later. */
@Injectable()
export class ErasureService {
  async request(ctx: RequestCtx, countryId: string, householdId: string, body: RequestErasureInput): Promise<HouseholdErasure> {
    return withTx(ctx, async (tx) => {
      const h = (await sql<{ ref_code: string | null; erased: boolean }>`
        select ref_code, erased_at is not null as erased from households where id = ${householdId}::uuid and country_id = ${countryId}::uuid for update`.execute(tx)).rows[0];
      if (!h) throw new NotFoundException('household not found');
      if (h.erased) throw householdErased();
      if ((h.ref_code ?? '') !== (body.refCode ?? '').toUpperCase()) {
        throw new UnprocessableEntityException({ error: 'erasure_ref_mismatch', message: 'The reference code you typed is not this family\'s, so nothing was deleted. Copy the code from the top of the family\'s page and try again.' });
      }
      if (await this.current(tx, householdId)) {
        throw new ConflictException({ error: 'erasure_already_open', message: 'The deletion of this family\'s data was already asked for. Its date is on the family\'s page, where the Country Manager can cancel it.' });
      }
      const blockers = await this.blockers(tx, householdId);
      if (blockers.length > 0) {
        throw new UnprocessableEntityException({ error: 'erasure_blocked', message: `This family's data cannot be deleted yet. ${blockers.map((b) => WHO[b.code]).join(' ')}`, params: { blockers } });
      }
      await sql`select app.request_erasure(${householdId}::uuid, ${body.reason})`.execute(tx).catch((e: unknown) => {
        if (pgCode(e) === '42501') throw notCountryManager();
        throw e;
      });
      return (await this.current(tx, householdId))!;
    });
  }

  async cancel(ctx: RequestCtx, countryId: string, id: string): Promise<{ ok: true }> {
    return withTx(ctx, async (tx) => {
      const e = (await sql`select 1 from erasures where id = ${id}::uuid and country_id = ${countryId}::uuid`.execute(tx)).rows[0];
      if (!e) throw new NotFoundException('erasure not found');
      const r = await sql<{ ok: boolean }>`select app.cancel_erasure(${id}::uuid) as ok`.execute(tx).catch((err: unknown) => {
        if (pgCode(err) === '42501') throw notCountryManager();
        throw err;
      });
      if (!r.rows[0]!.ok) {
        throw new ConflictException({ error: 'erasure_not_waiting', message: 'This deletion can no longer be cancelled: it already ran or somebody cancelled it. Reload the page to see which.' });
      }
      return { ok: true };
    });
  }

  /** The deletion that waits or was done, or null. */
  async current(tx: Kysely<DB>, householdId: string): Promise<HouseholdErasure | null> {
    const e = (await sql<{ id: string; status: ErasureStatus; requested_at: Date; run_after: Date; erased_at: Date | null; requested_by: string | null; name_en: string | null; name_ar: string | null }>`
      select e.id, e.status, e.requested_at, e.run_after, e.erased_at, e.requested_by, u.name_en, u.name_ar
      from erasures e left join users u on u.id = e.requested_by
      where e.household_id = ${householdId}::uuid and e.status <> 'cancelled'`.execute(tx)).rows[0];
    if (!e) return null;
    return {
      id: e.id, status: e.status, requestedAt: e.requested_at.toISOString(), requestedBy: e.requested_by ? { nameEn: e.name_en, nameAr: e.name_ar } : null,
      runAfter: e.run_after.toISOString(), blockers: e.status === 'waiting' ? await this.blockers(tx, householdId) : [], erasedAt: e.erased_at ? e.erased_at.toISOString() : null,
    };
  }

  private async blockers(tx: Kysely<DB>, householdId: string): Promise<ErasureBlocker[]> {
    const r = await sql<{ code: ErasureBlockerCode; clears_on: string | null }>`select code, clears_on::text as clears_on from app.erasure_blockers(${householdId}::uuid)`.execute(tx);
    return r.rows.map((b) => ({ code: b.code, clearsOn: b.clears_on }));
  }
}

const notCountryManager = () => new ForbiddenException({ error: 'permission_denied', message: 'Only the Country Manager can delete a family\'s data or cancel it.', params: { needsRole: 'country_manager' } });
