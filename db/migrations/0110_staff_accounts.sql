-- Registering staff gets its own permission (owner's decision, 2026-12-24). No role holds it; a System Admin gives it to a Country
-- Manager, one person at a time. In their own unlocked countries, the holder makes accounts for Case Workers, Intake only and View
-- only, takes permissions away from those people and deactivates them. Nothing else: everything a holder may not do is refused here
-- too, whatever the API sends. The TypeScript constants in packages/shared/src/permissions.ts are the source (db/reporting.test.ts and
-- db/staff-accounts.test.ts compare).
-- Recovery: forward fix only (additive). Dropping the three triggers takes the database limits away and leaves those of the API.

insert into app.known_permissions (permission) values ('staff_accounts');
insert into app.locked_permissions (permission, role) values ('staff_accounts', 'country_manager');

-- STAFF_ROLES in permissions.ts
create function app.staff_roles() returns text[]
language sql immutable
set search_path = pg_catalog
as $$ select array['case_worker', 'intake_only', 'view_only'] $$;

-- The unlocked countries where this person registers staff.
create function app.staff_account_countries(p_user uuid) returns uuid[]
language sql stable security definer
set search_path = pg_catalog, pg_temp
as $$
  select coalesce(array_agg(c.id), '{}'::uuid[]) from public.countries c
   where c.locked_at is null and app.staff_has_permission(p_user, c.id, 'staff_accounts')
     and exists (select 1 from public.users u where u.id = p_user and u.deactivated_at is null)
$$;

-- Why the session's holder may not act on this person; null when they may. A definer function because the holder's session cannot see
-- roles in other countries: a Finance user of Egypt would look like only a Case Worker of Gaza.
create function app.staff_target_problem(p_target uuid) returns text
language sql stable security definer cost 1000 -- the user list asks it last, after the cheap conditions
set search_path = pg_catalog, pg_temp
as $$
  with me as (select app.setting_uuid('app.user_id') as id),
       mine as (select app.staff_account_countries((select id from me)) as ids),
       r as (select country_id, role from public.user_country_roles where user_id = p_target)
  select case
    when p_target = (select id from me) then 'self'
    when not exists (select 1 from r, mine where r.country_id = any (mine.ids)) then 'not_found'
    when exists (select 1 from r where r.role <> all (app.staff_roles())) then 'other_role'
    when exists (select 1 from r, mine where r.country_id <> all (mine.ids)) then 'other_country'
  end
$$;

-- May the session's user make this change? Whoever holds `users` may; a holder of staff_accounts only what is listed here.
create function app.staff_write_allowed(p_what text, p_user uuid, p_country uuid, p_value text) returns boolean
language plpgsql volatile security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_me uuid := app.setting_uuid('app.user_id');
  v_mine uuid[];
begin
  if v_me is null then -- the first-admin script; every API request has a user
    return true;
  end if;
  if exists (select 1 from public.countries c where app.staff_has_permission(v_me, c.id, 'users')) then
    return true;
  end if;
  -- ADMIN_FLOOR_LOCK_KEY of admin-floor.ts: changes of access wait for each other, and what is read below is what they left
  perform pg_advisory_xact_lock(7310001);
  v_mine := app.staff_account_countries(v_me);
  return coalesce(case p_what
    when 'user' then cardinality(v_mine) > 0
    when 'deactivate' then app.staff_target_problem(p_user) is null
    -- only for a person made in this transaction: created_at is its now()
    when 'role' then p_country = any (v_mine) and p_value = any (app.staff_roles())
      and exists (select 1 from public.users u where u.id = p_user and u.created_at = now())
    when 'override' then p_value = 'revoke' and p_country = any (v_mine) and app.staff_target_problem(p_user) is null
  end, false); -- reactivating, deleting, changing or moving a row: no
end $$;

create function app.guard_staff_write() returns trigger
language plpgsql
set search_path = pg_catalog, pg_temp
as $$
declare
  v_what text;
  v_ok boolean;
  v_free text[]; -- the columns of `users` this change may touch without `users`
begin
  -- the API's role and any login that has its rights; not the owner (migrations, definer functions)
  if not pg_has_role(current_user, 'app_api', 'usage') then
    return coalesce(new, old);
  end if;
  if tg_table_name = 'users' then
    if tg_op = 'UPDATE' then
      -- their own name and language, and the identity their first sign-in binds: whoever could set another person's email or
      -- cognito_sub could sign in as them, and a new created_at would open the 'role' rule for an existing person
      v_free := '{deactivated_at}'::text[]
        || case when old.id = app.setting_uuid('app.user_id') then '{name_en,name_ar,locale}'::text[] else '{}' end
        || case when old.id = app.setting_uuid('app.user_id') and old.cognito_sub is null then '{cognito_sub}'::text[] else '{}' end;
    end if;
    v_what := case
      -- a system user is not in the list of people; a later created_at would open the 'role' rule again
      when tg_op = 'INSERT' then case when new.is_system or new.created_at is distinct from now() then 'odd_user' else 'user' end
      when (to_jsonb(new) - v_free) is distinct from (to_jsonb(old) - v_free) then 'person'
      when new.deactivated_at is not distinct from old.deactivated_at then null
      when old.deactivated_at is null then 'deactivate'
      else 'reactivate' end;
    v_ok := v_what is null or app.staff_write_allowed(v_what, new.id, null, null);
  elsif tg_op = 'DELETE' then
    v_ok := app.staff_write_allowed('delete', old.user_id, old.country_id, null);
  elsif tg_table_name = 'user_country_roles' then
    v_ok := app.staff_write_allowed(case tg_op when 'INSERT' then 'role' else 'role_change' end, new.user_id, new.country_id, new.role);
  else
    v_what := 'override';
    if tg_op = 'UPDATE' and (new.user_id, new.country_id, new.permission) is distinct from (old.user_id, old.country_id, old.permission) then
      v_what := 'moved';
    end if;
    v_ok := app.staff_write_allowed(v_what, new.user_id, new.country_id, new.effect);
  end if;
  if not v_ok then
    raise exception 'staff_write_refused' using errcode = '42501';
  end if;
  return coalesce(new, old);
end $$;

create trigger guard_staff_write before insert or update on users
  for each row execute function app.guard_staff_write();
create trigger guard_staff_write before insert or update or delete on user_country_roles
  for each row execute function app.guard_staff_write();
create trigger guard_staff_write before insert or update or delete on user_permission_overrides
  for each row execute function app.guard_staff_write();

alter table staff_notifications drop constraint staff_notifications_kind_check;
alter table staff_notifications add constraint staff_notifications_kind_check
  check (kind in ('zakat_changes', 'override_added', 'export_threshold', 'schedule_created', 'schedule_blocked', 'staff_account_created'));

-- Tells every active System Admin of the account the session's user has just made, in a country of the new person. Ids only.
create function app.notify_staff_account(p_user uuid) returns void
language sql volatile security definer
set search_path = pg_catalog, pg_temp
as $$
  insert into public.staff_notifications (user_id, country_id, kind, payload)
  select distinct a.user_id, (select min(r.country_id::text)::uuid from public.user_country_roles r where r.user_id = n.id),
         'staff_account_created', jsonb_build_object('userId', n.created_by, 'staffId', n.id)
    from public.users n
    cross join public.user_country_roles a
    join public.users au on au.id = a.user_id and au.deactivated_at is null
   where n.id = p_user and n.created_by = app.setting_uuid('app.user_id') and n.created_at = now()
     and a.role = 'system_admin'
$$;

revoke all on function app.staff_roles(), app.staff_account_countries(uuid), app.staff_target_problem(uuid),
  app.staff_write_allowed(text, uuid, uuid, text), app.guard_staff_write(), app.notify_staff_account(uuid) from public;
grant execute on function app.staff_account_countries(uuid), app.staff_target_problem(uuid),
  app.staff_write_allowed(text, uuid, uuid, text), app.notify_staff_account(uuid) to app_api;
