-- A user may revoke or wipe a phone registered to their own account (a lost or stolen phone), whatever their role.
-- 0046 refused one's own phone even for a System Admin. Everything else is unchanged: a System Admin manages anyone's
-- phone; a Country Manager manages the phones of users holding a role in one of their countries, never a System Admin's.
-- The `visible` policy on devices needs no change: a user already sees their own phones (user_id = app.user_id).

create or replace function app.can_manage_device_user(p_target uuid) returns boolean
language sql stable security definer
set search_path = pg_catalog
as $$
  select app.setting_uuid('app.user_id') is not null
    and (
      p_target = app.setting_uuid('app.user_id')
      or exists (select 1 from public.user_country_roles me
                 where me.user_id = app.setting_uuid('app.user_id') and me.role = 'system_admin')
      or (exists (select 1 from public.user_country_roles me
                 join public.user_country_roles t on t.country_id = me.country_id and t.user_id = p_target
                 where me.user_id = app.setting_uuid('app.user_id') and me.role = 'country_manager')
      -- a Country Manager never acts on a System Admin's phone, whatever countries they share
      and not exists (select 1 from public.user_country_roles a where a.user_id = p_target and a.role = 'system_admin'))
    )
$$;
revoke all on function app.can_manage_device_user(uuid) from public;
grant execute on function app.can_manage_device_user(uuid) to app_api;
