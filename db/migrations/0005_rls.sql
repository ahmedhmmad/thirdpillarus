set local role app_owner;

-- Session country scope: app.country_ids is a comma-separated uuid list.
-- Empty/unset yields an empty array; malformed entries are ignored, never an error.
create function app.staff_country_ids() returns uuid[]
language sql stable
set search_path = pg_catalog
as $$
  select coalesce(
    array_agg(t.v::uuid),
    '{}'::uuid[])
  from unnest(string_to_array(coalesce(current_setting('app.country_ids', true), ''), ',')) as t(v)
  where t.v ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
$$;

-- The API resolves a user's countries from user_country_roles BEFORE app.country_ids
-- exists, which RLS would hide. This definer function bypasses RLS for that one lookup.
create function app.user_country_ids(p_user uuid) returns uuid[]
language sql stable security definer
set search_path = pg_catalog
as $$
  select coalesce(array_agg(distinct country_id), '{}'::uuid[])
  from public.user_country_roles where user_id = p_user
$$;

revoke all on function app.staff_country_ids(), app.user_country_ids(uuid) from public;
grant execute on function app.staff_country_ids() to app_api, app_worker, app_hooks, app_public, app_migrator;
grant execute on function app.user_country_ids(uuid) to app_api;

alter table user_country_roles enable row level security;
alter table user_country_roles force row level security;
alter table user_permission_overrides enable row level security;
alter table user_permission_overrides force row level security;
alter table program_countries enable row level security;
alter table program_countries force row level security;

-- User-facing role: scoped by session countries, for all commands (USING also
-- applies as WITH CHECK, so rows cannot be inserted or moved to another country).
-- (SELECT ...) makes the planner evaluate the function once per query (InitPlan).
create policy country_scope on user_country_roles for all to app_api, app_public
  using (country_id = any (((select app.staff_country_ids())::uuid[])))
  with check (country_id = any (((select app.staff_country_ids())::uuid[])));
create policy country_scope on user_permission_overrides for all to app_api, app_public
  using (country_id = any (((select app.staff_country_ids())::uuid[])))
  with check (country_id = any (((select app.staff_country_ids())::uuid[])));
create policy country_scope on program_countries for all to app_api, app_public
  using (country_id = any (((select app.staff_country_ids())::uuid[])))
  with check (country_id = any (((select app.staff_country_ids())::uuid[])));

-- System roles (hooks, worker, migrator) get no table-level read of these tables:
-- they must go through specific SECURITY DEFINER functions.
revoke select on user_country_roles, user_permission_overrides, program_countries
  from app_hooks, app_worker, app_migrator;

-- SECURITY DEFINER functions run as app_owner, which FORCE RLS also binds.
-- Let the owner read user_country_roles so app.user_country_ids works.
create policy owner_read on user_country_roles for select to app_owner using (true);
