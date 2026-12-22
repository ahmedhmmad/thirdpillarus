import { sql, type RawBuilder } from 'kysely';
import { MEDICAL_RULE_FIELDS } from '@bms/shared';

export interface MatchRow { household_id: string; program_id: string; name_ar: string; name_en: string; in_review: boolean; not_now: boolean }

/**
 * Every program an approved family matches and is not in, as the nightly job last recorded it (program_suggestions, 0095), whether it
 * was recorded silently on the first night or opened an item in Needs review. `scope` limits the rows of `s`.
 * The rule for "never suggest" lives here, as app.suggestion_settled does for the job:
 *   * not a program the family is in or waits for, nor one an approver denied (the job forgets a denial once the family's facts change);
 *   * `not_now`: staff said "Not now" at Program fit. Suggesting leaves these out; Program fit itself still lets staff change their mind.
 * Programs that are off, not offered here, without rules or with rules on medical answers are left out: the job does not look at them, so
 * what it recorded earlier says nothing now, and a list open to every reader must not hint at a medical answer.
 */
export const programMatches = (scope: RawBuilder<unknown>) => sql<MatchRow>`
  select s.household_id, s.program_id, mp.name_ar, mp.name_en,
         exists (select 1 from review_items mr where mr.household_id = s.household_id and mr.program_id = s.program_id and mr.kind = 'program_suggestion' and mr.status = 'open') as in_review,
         exists (select 1 from program_fit_decisions mf where mf.household_id = s.household_id and mf.program_id = s.program_id and mf.decision = 'not_now') as not_now
  from program_suggestions s
  join households mh on mh.id = s.household_id and mh.status in ('active', 'active_imported')
  join programs mp on mp.id = s.program_id and mp.active
  join program_countries mc on mc.program_id = s.program_id and mc.country_id = s.country_id
  join program_rules ml on ml.program_id = s.program_id and jsonb_array_length(ml.rules) > 0
  where s.status = 'known' and ${scope}
    and not exists (select 1 from enrollments me where me.household_id = s.household_id and me.program_id = s.program_id and me.status in ('active', 'waiting_list'))
    and not exists (select 1 from jsonb_array_elements(ml.rules) mk where mk ->> 'field' = any (${[...MEDICAL_RULE_FIELDS]}::text[]))`;
