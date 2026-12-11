import { sql, type Kysely } from 'kysely';
import type { ReviewKind } from '@bms/shared';
import type { DB } from '../../platform/db';

export interface ReviewRefs {
  countryId: string;
  householdId: string;
  /** Required for zakat_review. */
  personId?: string | null;
  assessmentId?: string | null;
}

/**
 * Opens a review item inside the caller's transaction, or reuses the open one that already covers it:
 * one open item per household and kind, and one open zakat_review per person. Plain SQL so the zakat and families
 * services can both use it without importing each other's modules. Returns the item id and whether it is new.
 */
export async function openReviewItem(tx: Kysely<DB>, kind: ReviewKind, refs: ReviewRefs): Promise<{ id: string; created: boolean }> {
  const person = refs.personId ?? null;
  const ins = await sql<{ id: string }>`
    insert into review_items (country_id, kind, household_id, person_id, assessment_id)
    values (${refs.countryId}::uuid, ${kind}, ${refs.householdId}::uuid, ${person}::uuid, ${refs.assessmentId ?? null}::uuid)
    on conflict do nothing
    returning id`.execute(tx);
  if (ins.rows[0]) return { id: ins.rows[0].id, created: true };
  // A reused zakat_review item follows the newest assessment, so a decision on it is never judged stale.
  if (kind === 'zakat_review' && refs.assessmentId) {
    const upd = await sql<{ id: string }>`
      update review_items set assessment_id = ${refs.assessmentId}::uuid
      where person_id = ${person}::uuid and kind = 'zakat_review' and status = 'open' returning id`.execute(tx);
    if (upd.rows[0]) return { id: upd.rows[0].id, created: false };
  }
  const open = await sql<{ id: string }>`
    select id from review_items
    where kind = ${kind} and status = 'open'
      and (case when ${kind} = 'zakat_review' then person_id = ${person}::uuid else household_id = ${refs.householdId}::uuid end)
    limit 1`.execute(tx);
  return { id: open.rows[0]!.id, created: false };
}

/** A new assessment that is NOT needs_review settles the person's open zakat_review item: done, decision { auto: 'superseded', assessmentId }. */
export async function closeSupersededZakatReview(tx: Kysely<DB>, personId: string, assessmentId: string): Promise<void> {
  await sql`
    update review_items
    set status = 'done', decision = jsonb_build_object('auto', 'superseded', 'assessmentId', ${assessmentId}::text),
        decided_by = app.setting_uuid('app.user_id'), decided_at = now()
    where person_id = ${personId}::uuid and kind = 'zakat_review' and status = 'open'`.execute(tx);
}
