-- The phone that hosts a distribution's local network (spec §6). Only the public SHA-256 pin of its certificate leaves the phone.
-- One row per registration, kept as history: a hub that is replaced gets replaced_at (0103) and the next one is a new row. The
-- partial unique index allows one current registration per distribution, also when two phones register at the same moment.

-- May this person act as a supervisor of the distribution now: host its hub and approve with a PIN? They are on its staff, their
-- account is active, and they hold both permissions in its country. False for a distribution outside the session's countries.
create function app.field_supervisor(p_distribution uuid, p_user uuid) returns boolean
language sql stable security definer
set search_path = pg_catalog, pg_temp
as $$
  select exists (
    select 1 from public.distributions d
    join public.distribution_staff s on s.distribution_id = d.id and s.user_id = p_user
    join public.users u on u.id = s.user_id and u.deactivated_at is null
    where d.id = p_distribution and d.country_id = any (app.staff_country_ids())
      and app.staff_has_permission(p_user, d.country_id, 'approve_overrides')
      and app.staff_has_permission(p_user, d.country_id, 'distributions'))
$$;
revoke all on function app.field_supervisor(uuid, uuid) from public;
grant execute on function app.field_supervisor(uuid, uuid) to app_api;

create table field_hubs (
  id uuid primary key default gen_random_uuid(),
  distribution_id uuid not null,
  country_id uuid not null,
  device_id uuid not null references devices(id),
  user_id uuid not null default app.setting_uuid('app.user_id') references users(id),
  fingerprint text not null unique check (fingerprint ~ '^[a-f0-9]{64}$'),
  registered_at timestamptz not null default now(),
  released_at timestamptz,
  replaced_at timestamptz,
  replaced_reason text check (char_length(btrim(replaced_reason)) between 3 and 500),
  replaced_by_supervisor uuid references users(id),
  check (replaced_at is not null or (replaced_reason is null and replaced_by_supervisor is null)),
  foreign key (distribution_id, country_id) references distributions(id, country_id)
);
create unique index field_hubs_current on field_hubs (distribution_id) where replaced_at is null;
create index field_hubs_distribution on field_hubs (distribution_id, registered_at);
alter table field_hubs enable row level security;
alter table field_hubs force row level security;
revoke all on field_hubs from app_api, app_worker, app_hooks, app_migrator, app_public;
grant select, insert on field_hubs to app_api;
create policy assigned_reader on field_hubs for select to app_api using (
  country_id = any (((select app.staff_country_ids())::uuid[]))
  and exists (select 1 from distribution_staff s where s.distribution_id = field_hubs.distribution_id
    and s.user_id = app.setting_uuid('app.user_id'))
);
create policy own_host on field_hubs for insert to app_api with check (
  user_id = app.setting_uuid('app.user_id')
  and country_id = any (((select app.staff_country_ids())::uuid[]))
  and released_at is null and replaced_at is null
  and app.field_supervisor(distribution_id, user_id)
  and exists (select 1 from devices d where d.id = field_hubs.device_id and d.user_id = field_hubs.user_id
    and d.platform = 'android' and d.revoked_at is null and d.wipe_requested_at is null)
);
create policy owner_read on field_hubs for select to app_owner using (true);
select app.attach_audit('field_hubs');
