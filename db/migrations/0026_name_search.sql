-- Name search fix (RF1, task-19 staging run). Two problems with `persons.name_search % app.normalize_name(q)`:
--  1. name_search is normalize_name(name_ar || ' ' || name_en), and `%` is whole-string similarity (threshold 0.3), so an
--     Arabic-only query ("النجار", "محمد", even the full Arabic name) never reached the threshold against the bilingual string.
--  2. Under RLS (app_api) the planner never used persons_name_search: pg_trgm operators are not leakproof, so they cannot be
--     index conditions ahead of the country_scope policy, and every search filtered every person of the session's countries.
--
-- The match: EVERY WORD of the normalized query must match a whole word of the name,
--   name_search %>> w   (strict_word_similarity(w, name_search) >= 0.5, pinned below)
-- so the family name alone, the first name alone, first + family with the father's name skipped, and either language all match,
-- while a two-letter query does not match every name that merely starts with it. normalize_name folds the variants
-- (alef forms, ة/ه, ى/ي, diacritics, tatweel, عبد + next word, a leading ال) before the split. Up to 6 words take part.
-- Words shorter than 2 characters are dropped (an initial, "M Najjar", "محمد ع النجار"): one letter can never reach 0.5 and would
-- otherwise empty the whole AND. A query with no word of 2+ characters matches nobody.
--
-- No prefix match for a half-typed last word ("محمد النج"). It is not cheap here: LIKE and regex conditions on name_search were
-- never served by persons_name_search in our plans (EXPLAIN as app_owner, even with seq scans off and the other indexes dropped,
-- they stayed filters over every person of the country), a prefix under 3 letters has no trigram to look up at all, and
-- normalize_name drops a leading ال only before 2+ letters, so a typed "الن" could not prefix-match the stored "نجار" anyway.
-- The strict match still tolerates one missing or wrong letter in a longer word ("Mohamed" finds "Mohammed").
--
-- It runs as app_owner (owner_read, using true) so each `%>>` is a persons_name_search index condition, and it keeps the
-- country scope itself: p_country must be one of the session's countries, and only household ids of that country come back
-- (the caller's households query applies RLS again).
--
-- Pinned settings, for this function only:
--  - pg_trgm.strict_word_similarity_threshold = 0.5, so a server, database or session setting cannot change who is found.
--  - cpu_operator_cost = 0.25: pg_trgm's operators are costed like `=` (procost 1) but take tens of microseconds per row, so
--    without it the planner prefers a (country_id, ...) btree plus a filter over every person of the country (measured
--    70-110 ms at 5,000 persons) to the trigram index (1-2 ms) whenever its row estimate is vague.
--
-- Load pg_trgm's library in this session first. Until it is loaded, pg_trgm.* is only a placeholder setting, and a
-- non-superuser (the RDS migrator) may not attach a placeholder to a function: "permission denied to set parameter".
-- Calling any pg_trgm function loads it and registers the real, user-settable parameter. Tests migrate as superuser,
-- which is why only the staging deploy caught this. Calls at run time are unaffected.
select public.show_trgm('a');

create function app.household_ids_by_name(p_country uuid, p_q text) returns setof uuid
language plpgsql stable security definer
set search_path = pg_catalog
set pg_trgm.strict_word_similarity_threshold = 0.5
set cpu_operator_cost = 0.25
rows 50
as $$
declare
  w text[] := array(select x from unnest(regexp_split_to_array(app.normalize_name(p_q), '[^[:alnum:]]+')) as x where char_length(x) >= 2);
  n integer := least(coalesce(array_length(w, 1), 0), 6);
  conds text;
begin
  if n = 0 or p_country is null or not (p_country = any (app.staff_country_ids())) then
    return;
  end if;
  select string_agg(format('p.name_search operator(public.%%>>) $2[%s]', i), ' and ') into conds from generate_series(1, n) i;
  return query execute 'select p.household_id from public.persons p where p.country_id = $1 and ' || conds using p_country, w;
end $$;
revoke all on function app.household_ids_by_name(uuid, text) from public;
grant execute on function app.household_ids_by_name(uuid, text) to app_api;
