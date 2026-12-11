import { sql, type RawBuilder } from 'kysely';

/**
 * The person's current determination (newest valid_from). A determination whose valid_to has passed is
 * reported as needs_review with reason `expired` by every read: use this fragment, never the raw table.
 * Columns: status, reason, valid_from, valid_to, assessment_id, expired.
 */
export function currentDeterminationOf(personId: RawBuilder<unknown>): RawBuilder<unknown> {
  return sql`
    select case when d.valid_to is not null and d.valid_to <= now() then 'needs_review' else d.status end as status,
           case when d.valid_to is not null and d.valid_to <= now() then 'expired' else d.reason end as reason,
           d.valid_from, d.valid_to, d.assessment_id, (d.valid_to is not null and d.valid_to <= now()) as expired
    from zakat_eligibility_determinations d
    where d.person_id = ${personId}
    order by d.valid_from desc, d.created_at desc, d.id limit 1`;
}
