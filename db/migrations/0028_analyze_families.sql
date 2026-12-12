-- Fresh planner statistics after an import commit (task-19 staging run). The families tables had never been analyzed, so the
-- planner estimated one row everywhere and chose plans that read every person once per household. A bulk import into an
-- empty or small table leaves the same stale statistics until autoanalyze happens to run.
--
-- The worker calls this after app.import_commit_chunk has finished a batch (its own statement, after the chunks committed).
-- ANALYZE needs the table owner (PG16), hence SECURITY DEFINER as app_owner; unlike VACUUM it may run inside a function
-- and a transaction. It takes SHARE UPDATE EXCLUSIVE locks only, so it never blocks reads or writes; it does wait for another
-- analyze, autovacuum or DDL on the same table, so lock_timeout bounds that wait (the worker logs the failure and moves on).
-- Worker only, and only after a run that committed households.
create function app.analyze_families() returns void
language plpgsql security definer
set search_path = pg_catalog
set lock_timeout = '2s'
as $$
begin
  analyze public.households, public.persons, public.person_contacts, public.phone_numbers, public.person_relations,
          public.zakat_assessments, public.zakat_eligibility_determinations, public.review_items, public.enrollments,
          public.import_rows;
end $$;
revoke all on function app.analyze_families() from public;
grant execute on function app.analyze_families() to app_worker;
