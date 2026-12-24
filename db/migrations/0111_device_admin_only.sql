-- Revoking or wiping another person's phone is for a System Admin only (owner's decision, 2026-12-24). A Country Manager could do it
-- for the staff of their countries, through the API; the web never offered it.
--
-- 1. app.can_manage_device_user loses its Country Manager rule. It decides app.revoke_device, app.request_device_wipe, the list of
--    another person's phones, and the `visible` policy on devices. Nothing else reads another person's phone through that policy: the hub
--    and PIN policies (0099, 0100) read the caller's own phone, and 0103 reads phones in definer functions. One's own phone is unchanged.
-- 2. app.field_sync_device (0049) used the same function to say who may send another person's queue. That keeps the rule it had, in a
--    function of its own.
-- Recovery: forward fix only (two functions replaced, one added; no data changes).

-- May the session's user send the queue saved on this person's phone? The rule of 0097.
create function app.can_send_for_device_user(p_target uuid) returns boolean
language sql stable security definer
set search_path = pg_catalog, pg_temp
as $$
  select app.can_manage_device_user(p_target)
    or (exists (select 1 from public.user_country_roles me
                join public.user_country_roles t on t.country_id = me.country_id and t.user_id = p_target
                where me.user_id = app.setting_uuid('app.user_id') and me.role = 'country_manager')
      -- never for a System Admin's phone, whatever countries they share
      and not exists (select 1 from public.user_country_roles a where a.user_id = p_target and a.role = 'system_admin'))
$$;
revoke all on function app.can_send_for_device_user(uuid) from public;

create or replace function app.field_sync_device(p_device uuid)
returns table (owner_id uuid, owner_name text, revoked boolean, owner_deactivated boolean)
language sql stable security definer
set search_path = pg_catalog
as $$
  select d.user_id, coalesce(u.name_en, u.email), d.revoked_at is not null or d.wiped_at is not null, u.deactivated_at is not null
  from public.devices d join public.users u on u.id = d.user_id
  where d.id = p_device and app.setting_uuid('app.user_id') is not null
    and (d.user_id = app.setting_uuid('app.user_id') or app.can_send_for_device_user(d.user_id))
$$;

-- One's own phone, or anyone's for a holder of `users` in any country (a System Admin).
create or replace function app.can_manage_device_user(p_target uuid) returns boolean
language sql stable security definer
set search_path = pg_catalog
as $$
  select app.setting_uuid('app.user_id') is not null
    and (
      p_target = app.setting_uuid('app.user_id')
      or exists (select 1 from public.countries c where app.staff_has_permission(app.setting_uuid('app.user_id'), c.id, 'users'))
    )
$$;
