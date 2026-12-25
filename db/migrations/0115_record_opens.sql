-- Misuse alerts (task B1): who opened which family's page, once per clock hour. The opening itself never waits for this: the API calls
-- app.record_open inside a savepoint and shows the page whatever happens. Kept 90 days (0116 deletes older rows).
-- Deliberately without an audit trigger, like rate_counters (0055): it is itself a log, and each opening would be written twice.
-- Recovery: forward fix only (additive). Dropping the table loses the openings, nothing else.

create table record_opens (
  user_id uuid not null references users (id),
  household_id uuid not null references households (id) on delete cascade,
  country_id uuid not null references countries (id),
  hour timestamptz not null,
  opened_at timestamptz not null default now(),
  primary key (user_id, household_id, hour)
);
create index record_opens_hour on record_opens (hour);
create index record_opens_household on record_opens (household_id);

-- Written and read only through definer functions (they run as app_owner, which FORCE RLS also binds).
alter table record_opens enable row level security;
alter table record_opens force row level security;
create policy owner_all on record_opens for all to app_owner using (true) with check (true);
revoke all on record_opens from public, app_api, app_worker, app_hooks, app_migrator, app_public;

-- The session's user opened this family's page. A second opening in the same hour changes nothing; a family outside the session's
-- countries records nothing.
create function app.record_open(p_household uuid) returns void
language sql volatile security definer
set search_path = pg_catalog, pg_temp
as $$
  insert into public.record_opens (user_id, household_id, country_id, hour)
  select app.setting_uuid('app.user_id'), h.id, h.country_id, date_trunc('hour', now(), 'UTC')
    from public.households h
   where h.id = p_household and h.country_id = any (((select app.staff_country_ids())::uuid[]))
  on conflict do nothing
$$;
revoke all on function app.record_open(uuid) from public;
grant execute on function app.record_open(uuid) to app_api;
