-- Permission lookups need the user's own rows in EVERY country, but RLS on these tables
-- is scoped to app.country_ids. These definer functions return only the given user's rows.
create function app.user_roles(p_user uuid) returns table (country_id uuid, role text)
language sql stable security definer
set search_path = pg_catalog
as $$
  select r.country_id, r.role from public.user_country_roles r where r.user_id = p_user
$$;

create function app.user_overrides(p_user uuid) returns table (country_id uuid, permission text, effect text)
language sql stable security definer
set search_path = pg_catalog
as $$
  select o.country_id, o.permission, o.effect from public.user_permission_overrides o where o.user_id = p_user
$$;

revoke all on function app.user_roles(uuid), app.user_overrides(uuid) from public;
grant execute on function app.user_roles(uuid), app.user_overrides(uuid) to app_api;

-- FORCE RLS binds the definer (app_owner) too.
create policy owner_read on user_permission_overrides for select to app_owner using (true);
