-- Locking and unlocking a country gets its own permission (owner's decision, 2026-12-23). System Admins hold it; they can give it to a
-- Country Manager, one person at a time. The TypeScript constants in packages/shared/src/permissions.ts are the source
-- (db/reporting.test.ts compares the two).
-- country_unlock_approvals (0010) is no longer written: one person is enough to unlock. It keeps its history.
-- Recovery: forward fix only (additive).

insert into app.known_permissions (permission) values ('country_lock');
insert into app.role_permissions (role, permission) values ('system_admin', 'country_lock');
insert into app.locked_permissions (permission, role) values ('country_lock', 'country_manager'), ('country_lock', 'system_admin');

-- The locked countries this person may unlock. Being in this list opens nothing else in them.
create function app.unlockable_country_ids(p_user uuid) returns uuid[]
language sql stable security definer
set search_path = pg_catalog, pg_temp
as $$
  select coalesce(array_agg(c.id order by c.code), '{}'::uuid[]) from public.countries c
   where c.locked_at is not null and app.staff_has_permission(p_user, c.id, 'country_lock')
$$;

-- People left with no unlocked country, System Admins aside: their sessions end when a country is locked. A definer function because
-- whoever locks may be a Country Manager, who sees only their own country's roles.
create function app.locked_out_user_ids() returns setof uuid
language sql stable security definer
set search_path = pg_catalog, pg_temp
as $$
  select r.user_id from public.user_country_roles r join public.countries c on c.id = r.country_id
   group by r.user_id
  having bool_and(c.locked_at is not null) and not bool_or(r.role = 'system_admin')
$$;

revoke all on function app.unlockable_country_ids(uuid), app.locked_out_user_ids() from public;
grant execute on function app.unlockable_country_ids(uuid), app.locked_out_user_ids() to app_api;
