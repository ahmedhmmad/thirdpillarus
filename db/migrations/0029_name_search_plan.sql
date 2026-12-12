-- Name search plan that does not depend on table statistics (fix/list-search-plan-robust, measured on staging 2026-12-12).
--
-- 0027 analyzes households and persons while they are still empty, so after the first import the planner believes persons
-- holds almost nothing; and a GIN index built on an empty table keeps "no entries" in its metapage until a VACUUM. With
-- either stale (ANALYZE alone does not refresh the GIN counts, so app.analyze_families() after an import does not either),
-- household_ids_by_name's `p.country_id = $1 and p.name_search %>> w` was planned as a btree scan of the whole country (or a
-- sequential scan) with %>> as a filter: 35-60 ms at 5,000 persons instead of 2-7 ms through persons_name_search, and it grows
-- with the country.
--
-- Two changes leave the trigram index as the only index the planner can use, whatever the statistics say:
--  - the country check is `is not distinct from`, which no index can serve (country_id is not null, so it means `=`). Every
--    btree on persons leads with country_id, and those were the plans that won with empty statistics. The trigram condition
--    is now the only index condition; the GIN scan covers name_search across countries and the country is a filter on the
--    (few) matching rows.
--  - enable_seqscan = off for this function only, so a stale row estimate cannot pick a sequential scan instead.
-- The match rule, the pinned settings of 0026 (threshold 0.5, cpu_operator_cost 0.25), the scope check and the grants are
-- unchanged. CREATE OR REPLACE keeps the owner (app_owner) and the grants.
--
-- As in 0026: load pg_trgm's library first, so pg_trgm.strict_word_similarity_threshold is a real, user-settable parameter
-- for a non-superuser migrator (otherwise "permission denied to set parameter").
select public.show_trgm('a');

create or replace function app.household_ids_by_name(p_country uuid, p_q text) returns setof uuid
language plpgsql stable security definer
set search_path = pg_catalog
set pg_trgm.strict_word_similarity_threshold = 0.5
set cpu_operator_cost = 0.25
set enable_seqscan = off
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
  return query execute 'select p.household_id from public.persons p where p.country_id is not distinct from $1 and ' || conds using p_country, w;
end $$;
