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
  const open = await sql<{ id: string }>`
    select id from review_items
    where kind = ${kind} and status = 'open'
      and (case when ${kind} = 'zakat_review' then person_id = ${person}::uuid else household_id = ${refs.householdId}::uuid end)
    limit 1`.execute(tx);
  return { id: open.rows[0]!.id, created: false };
}
