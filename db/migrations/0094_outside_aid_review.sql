-- Outside aid is looked at again every 12 months (plan 2026-12-22, Task 5, decision 9).
--   * households.outside_aid_reviewed_on: the day staff last confirmed it, on the country's calendar. Empty: never since approval.
--   * review kind outside_aid: one open item per household (review_items_open_household, 0022), opened by the nightly worker job
--     30 days before the 12 months are over, counted from the last review, else from approval, else from the day of the import.
-- Recovery: forward fix only (add-only). To undo: drop the two functions and the column, and restore the kind check of 0071.
alter table households add column outside_aid_reviewed_on date;

alter table review_items drop constraint review_items_kind_check;
alter table review_items add constraint review_items_kind_check
  check (kind in ('application', 'safeguarding_visit', 'missing_documents', 'zakat_review', 'message_problem', 'reply', 'outside_aid'));

-- The day the next review is due. One rule for the job and for the list.
create function app.outside_aid_due(p_reviewed date, p_approved timestamptz, p_created timestamptz, p_time_zone text) returns date
language sql stable
set search_path = pg_catalog
as $$
  select (coalesce(p_reviewed, (coalesce(p_approved, p_created) at time zone p_time_zone)::date) + interval '12 months')::date
$$;
revoke all on function app.outside_aid_due(date, timestamptz, timestamptz, text) from public;
grant execute on function app.outside_aid_due(date, timestamptz, timestamptz, text) to app_api;

-- The worker has no table access: this opens the items that are due as of p_now and returns how many. A repeat run adds nothing.
create function app.open_outside_aid_reviews(p_now timestamptz) returns integer
language sql security definer
set search_path = pg_catalog
as $$
  with ins as (
    insert into public.review_items (country_id, kind, household_id)
    select h.country_id, 'outside_aid', h.id
    from public.households h join public.countries c on c.id = h.country_id
    where h.status in ('active', 'active_imported')
      and app.outside_aid_due(h.outside_aid_reviewed_on, h.approved_at, h.created_at, c.time_zone) - 30 <= (p_now at time zone c.time_zone)::date
    on conflict do nothing
    returning 1
  )
  select count(*)::integer from ins
$$;
revoke all on function app.open_outside_aid_reviews(timestamptz) from public;
grant execute on function app.open_outside_aid_reviews(timestamptz) to app_worker;
