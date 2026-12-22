-- Per-person permissions (Users & roles, "Edit user"). The TypeScript rules in packages/shared/src/permissions.ts are the
-- source; db/reporting.test.ts compares the tables and permission-sql.e2e.test.ts the answers.
--   * programs is no longer locked to System Admin: it can be given to one person.
--   * role_limits: View only and Intake only never hold more than these, whatever is granted.
--   * view_permissions: an edit permission includes its view one; revoking the view revokes the edit.
--   * org_wide_permissions: not about one country, so taken away from a System Admin in one country they are taken away in all.
--   * a System Admin whose `users` was unticked no longer manages other people's phones.
-- Recovery: forward fix only (additive tables; the functions keep their signatures).

create table app.org_wide_permissions (permission text primary key);
insert into app.org_wide_permissions (permission) values ('users'), ('document_types'), ('zakat_settings'), ('messaging_settings'), ('consent_migration');

-- Per-person changes that did nothing under the old rules must not start to work with the new ones (asked with the old function):
--   * a programs grant left on someone who is no longer a System Admin;
--   * "View" of distributions or programs taken away from someone who holds Edit;
--   * Users & roles or Document types taken away from a System Admin in some countries, who kept using them through another. The other
--     organisation-wide permissions were also asked for per country, so there it did work: those rows stay, and now count everywhere.
-- One kind of row does change its meaning: "Records" taken away from someone who edits records now takes the editing away too.
-- FORCE RLS binds the owner too, and there is no owner policy for deleting here: allow it for these deletes only.
create policy tmp_0097 on user_permission_overrides for delete to app_owner using (true);
delete from user_permission_overrides o where o.permission = 'programs' and o.effect = 'grant'
  and not exists (select 1 from user_country_roles r where r.user_id = o.user_id and r.role = 'system_admin');
delete from user_permission_overrides o where o.permission in ('distributions_view', 'programs_view') and o.effect = 'revoke'
  and app.staff_has_permission(o.user_id, o.country_id, case o.permission when 'programs_view' then 'programs' else 'distributions' end);
delete from user_permission_overrides o where o.effect = 'revoke' and o.permission in ('users', 'document_types')
  and exists (select 1 from user_country_roles r where r.user_id = o.user_id and r.role = 'system_admin')
  and exists (select 1 from countries c where app.staff_has_permission(o.user_id, c.id, o.permission));
drop policy tmp_0097 on user_permission_overrides;

delete from app.locked_permissions where permission = 'programs';

create table app.role_limits (role text not null, permission text not null, primary key (role, permission));
create table app.view_permissions (edit text primary key, view text not null unique);
revoke all on app.role_limits, app.view_permissions, app.org_wide_permissions from public, app_api, app_worker, app_hooks, app_public, app_migrator;

insert into app.role_limits (role, permission) values
  ('view_only', 'dashboard'), ('view_only', 'beneficiaries'), ('view_only', 'records'), ('view_only', 'medical'), ('view_only', 'export'),
  ('intake_only', 'dashboard'), ('intake_only', 'intake'), ('intake_only', 'invitations');
insert into app.view_permissions (edit, view) values
  ('programs', 'programs_view'), ('distributions', 'distributions_view'), ('records_edit', 'records');

-- One permission from roles and the person's own change, before the view/edit rule (`own` in permissions.ts).
create function app.permission_from(p_roles text[], p_effect text, p_perm text) returns boolean
language sql stable security definer
set search_path = pg_catalog, pg_temp
as $$
  select case
    when p_effect = 'revoke' then false
    when exists (select 1 from app.role_permissions rp where rp.permission = p_perm and rp.role = any (p_roles)
                  and (not exists (select 1 from app.locked_permissions l where l.permission = p_perm)
                       or exists (select 1 from app.locked_permissions l where l.permission = p_perm and l.role = rp.role))) then true
    when p_effect = 'grant' then exists (
      select 1 from unnest(p_roles) r(role)
       where (not exists (select 1 from app.locked_permissions l where l.permission = p_perm)
              or exists (select 1 from app.locked_permissions l where l.permission = p_perm and l.role = r.role))
         and (not exists (select 1 from app.role_limits m where m.role = r.role)
              or exists (select 1 from app.role_limits m where m.role = r.role and m.permission = p_perm)))
    else false
  end
$$;
revoke all on function app.permission_from(text[], text, text) from public;

create or replace function app.staff_has_permission(p_user uuid, p_country uuid, p_perm text) returns boolean
language plpgsql stable security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_roles text[];
  v_edit text;
  v_view text;
  v_own text;
  v_other text;
begin
  if not exists (select 1 from app.known_permissions k where k.permission = p_perm) then
    return false;
  end if;
  select coalesce(array_agg(distinct r.role), '{}') into v_roles
    from (select ucr.role from public.user_country_roles ucr where ucr.user_id = p_user and ucr.country_id = p_country
          union
          select ucr.role from public.user_country_roles ucr where ucr.user_id = p_user and ucr.role = 'system_admin') r;
  if cardinality(v_roles) = 0 then
    return false;
  end if;
  if 'system_admin' = any (v_roles)
     and exists (select 1 from app.org_wide_permissions w where w.permission = p_perm)
     and exists (select 1 from public.user_permission_overrides o where o.user_id = p_user and o.permission = p_perm and o.effect = 'revoke') then
    return false;
  end if;
  select o.effect into v_own from public.user_permission_overrides o
   where o.user_id = p_user and o.country_id = p_country and o.permission = p_perm;
  select v.view into v_view from app.view_permissions v where v.edit = p_perm;
  if v_view is not null then
    select o.effect into v_other from public.user_permission_overrides o
     where o.user_id = p_user and o.country_id = p_country and o.permission = v_view;
    return app.permission_from(v_roles, v_own, p_perm) and v_other is distinct from 'revoke';
  end if;
  if app.permission_from(v_roles, v_own, p_perm) then
    return true;
  end if;
  select v.edit into v_edit from app.view_permissions v where v.view = p_perm;
  if v_edit is null or v_own = 'revoke' then
    return false;
  end if;
  select o.effect into v_other from public.user_permission_overrides o
   where o.user_id = p_user and o.country_id = p_country and o.permission = v_edit;
  return app.permission_from(v_roles, v_other, v_edit);
end $$;

-- 0063 said System Admin; `users` is what stands behind it, and it can now be unticked for one of them.
create or replace function app.can_manage_device_user(p_target uuid) returns boolean
language sql stable security definer
set search_path = pg_catalog
as $$
  select app.setting_uuid('app.user_id') is not null
    and (
      p_target = app.setting_uuid('app.user_id')
      or exists (select 1 from public.countries c where app.staff_has_permission(app.setting_uuid('app.user_id'), c.id, 'users'))
      or (exists (select 1 from public.user_country_roles me
                 join public.user_country_roles t on t.country_id = me.country_id and t.user_id = p_target
                 where me.user_id = app.setting_uuid('app.user_id') and me.role = 'country_manager')
      -- a Country Manager never acts on a System Admin's phone, whatever countries they share
      and not exists (select 1 from public.user_country_roles a where a.user_id = p_target and a.role = 'system_admin'))
    )
$$;
