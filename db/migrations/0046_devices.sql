-- Field-app devices (Phase 3c, Task 2). The app makes the id (a uuid kept on the phone), so a phone is the same row across sign-ins.
-- Writes go only through definer functions (register, touch, revoke, wipe), so a phone cannot un-revoke itself and every
-- administrative change is audited with its reason. app_api can only read, and RLS limits what it reads.

create table devices (
  id uuid primary key,
  user_id uuid not null references users (id),
  platform text not null check (platform in ('android', 'ios')),
  model text not null,
  os_version text not null,
  app_version text not null,
  registered_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  revoked_at timestamptz,
  revoked_by uuid references users (id),
  revoke_reason text,
  wipe_requested_at timestamptz,
  wipe_requested_by uuid references users (id),
  wipe_reason text,
  wiped_at timestamptz,
  check ((revoked_at is null) = (revoked_by is null)),
  check ((wipe_requested_at is null) = (wipe_requested_by is null)),
  check (wiped_at is null or wipe_requested_at is not null)
);
create index devices_user on devices (user_id, registered_at, id);

-- A session opened by the field app's sign-in remembers its phone, so revoking or wiping the phone can end it.
-- No foreign key: the phone signs in before it registers.
alter table sessions add column device_id uuid;
create index sessions_device on sessions (device_id) where device_id is not null and ended_at is null;

-- May the session user administer the devices of p_target? System Admins (the `users` permission is theirs alone) and
-- Country Managers for a user who holds a role in one of the manager's countries. Not oneself.
create function app.can_manage_device_user(p_target uuid) returns boolean
language sql stable security definer
set search_path = pg_catalog
as $$
  select app.setting_uuid('app.user_id') is not null
    and p_target is distinct from app.setting_uuid('app.user_id')
    and (
      exists (select 1 from public.user_country_roles me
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

alter table devices enable row level security;
alter table devices force row level security;
create policy visible on devices for select to app_api
  using (user_id = app.setting_uuid('app.user_id') or app.can_manage_device_user(user_id));
create policy owner_all on devices for all to app_owner using (true) with check (true);
revoke all on devices from app_api, app_worker, app_hooks, app_migrator, app_public;
grant select on devices to app_api;

-- Audit rows for creation and for the administrative changes only; a phone touching last_seen_at / app_version on every call is not logged.
create trigger audit_row_insert after insert on devices for each row execute function app.audit_row();
create trigger audit_row_admin after update of revoked_at, revoked_by, revoke_reason, wipe_requested_at, wipe_requested_by, wipe_reason, wiped_at
  on devices for each row execute function app.audit_row();

-- The owner of a device, whoever may see it (so a refusal can tell "no such device" from "not yours to manage").
create function app.device_user(p_id uuid) returns uuid
language sql stable security definer
set search_path = pg_catalog
as $$ select d.user_id from public.devices d where d.id = p_id $$;
revoke all on function app.device_user(uuid) from public;
grant execute on function app.device_user(uuid) to app_api;

-- Registers the phone for the session user, or refreshes its details. Returns the name of the current owner when the phone
-- belongs to another user (and changes nothing), else null.
create function app.register_device(p_id uuid, p_platform text, p_model text, p_os text, p_version text) returns text
language plpgsql security definer
set search_path = pg_catalog
as $$
declare
  me uuid := app.setting_uuid('app.user_id');
  d public.devices;
begin
  if me is null then
    raise exception 'sign in first' using errcode = '42501';
  end if;
  -- two first registrations of the same new id race: the loser falls through to the existing row
  insert into public.devices (id, user_id, platform, model, os_version, app_version) values (p_id, me, p_platform, p_model, p_os, p_version)
  on conflict (id) do nothing;
  if found then
    return null;
  end if;
  select * into d from public.devices where id = p_id for update;
  if d.user_id <> me then
    return (select u.name_en from public.users u where u.id = d.user_id);
  end if;
  update public.devices set platform = p_platform, model = p_model, os_version = p_os, app_version = p_version, last_seen_at = now()
  where id = p_id;
  return null;
end $$;
revoke all on function app.register_device(uuid, text, text, text, text) from public;
grant execute on function app.register_device(uuid, text, text, text, text) to app_api;

-- Called by the field guard on every field request: records the app version and the time, and says what the phone may do.
create function app.touch_device(p_id uuid, p_user uuid, p_version text)
returns table (user_id uuid, revoked boolean, wipe boolean)
language sql security definer
set search_path = pg_catalog
as $$
  update public.devices d set last_seen_at = now(), app_version = coalesce(p_version, d.app_version)
  where d.id = p_id and d.user_id = p_user
  returning d.user_id, d.revoked_at is not null or d.wiped_at is not null, d.wipe_requested_at is not null and d.wiped_at is null
$$;
revoke all on function app.touch_device(uuid, uuid, text) from public;
grant execute on function app.touch_device(uuid, uuid, text) to app_api;

-- Is this phone revoked or ordered wiped? (A session it opens may then reach only the field routes that let such a phone through.)
create function app.device_blocked(p_id uuid) returns boolean
language sql stable security definer
set search_path = pg_catalog
as $$ select coalesce((select d.revoked_at is not null or d.wipe_requested_at is not null from public.devices d where d.id = p_id), false) $$;
revoke all on function app.device_blocked(uuid) from public;
grant execute on function app.device_blocked(uuid) to app_api;

create function app.revoke_device(p_id uuid, p_reason text) returns void
language plpgsql security definer
set search_path = pg_catalog
as $$
declare
  me uuid := app.setting_uuid('app.user_id');
  d public.devices;
begin
  select * into d from public.devices where id = p_id for update;
  if not found then
    raise exception 'device % not found', p_id using errcode = 'P0002';
  end if;
  if not app.can_manage_device_user(d.user_id) then
    raise exception 'not allowed to manage the devices of this user' using errcode = '42501';
  end if;
  if d.revoked_at is not null then
    return;
  end if;
  update public.devices set revoked_at = now(), revoked_by = me, revoke_reason = p_reason where id = p_id;
  update public.sessions set ended_at = now() where device_id = p_id and ended_at is null;
  perform app.audit_business('device_revoked', p_reason, jsonb_build_object('deviceId', p_id, 'userId', d.user_id));
end $$;
revoke all on function app.revoke_device(uuid, text) from public;
grant execute on function app.revoke_device(uuid, text) to app_api;

create function app.request_device_wipe(p_id uuid, p_reason text) returns void
language plpgsql security definer
set search_path = pg_catalog
as $$
declare
  me uuid := app.setting_uuid('app.user_id');
  d public.devices;
begin
  select * into d from public.devices where id = p_id for update;
  if not found then
    raise exception 'device % not found', p_id using errcode = 'P0002';
  end if;
  if not app.can_manage_device_user(d.user_id) then
    raise exception 'not allowed to manage the devices of this user' using errcode = '42501';
  end if;
  if d.wipe_requested_at is not null then
    return;
  end if;
  update public.devices set wipe_requested_at = now(), wipe_requested_by = me, wipe_reason = p_reason where id = p_id;
  update public.sessions set ended_at = now() where device_id = p_id and ended_at is null;
  perform app.audit_business('device_wipe_requested', p_reason, jsonb_build_object('deviceId', p_id, 'userId', d.user_id));
end $$;
revoke all on function app.request_device_wipe(uuid, text) from public;
grant execute on function app.request_device_wipe(uuid, text) to app_api;

-- The phone confirms it deleted its data. Only the phone's own user, and only after a wipe was ordered.
create function app.mark_device_wiped(p_id uuid) returns void
language plpgsql security definer
set search_path = pg_catalog
as $$
declare
  me uuid := app.setting_uuid('app.user_id');
begin
  update public.devices set wiped_at = now() where id = p_id and user_id = me and wipe_requested_at is not null and wiped_at is null;
  if found then
    perform app.audit_business('device_wiped', 'the phone confirmed its data was deleted', jsonb_build_object('deviceId', p_id));
  end if;
end $$;
revoke all on function app.mark_device_wiped(uuid) from public;
grant execute on function app.mark_device_wiped(uuid) to app_api;
