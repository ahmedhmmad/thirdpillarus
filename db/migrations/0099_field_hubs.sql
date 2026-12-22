-- Only a public SHA-256 certificate pin leaves the Android host. A second
-- registration cannot overwrite the first one, even in a concurrent download.
create table field_hubs (
  distribution_id uuid primary key,
  country_id uuid not null,
  device_id uuid not null references devices(id),
  user_id uuid not null default app.setting_uuid('app.user_id') references users(id),
  fingerprint text not null unique check (fingerprint ~ '^[a-f0-9]{64}$'),
  registered_at timestamptz not null default now(),
  foreign key (distribution_id, country_id) references distributions(id, country_id)
);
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
  and exists (select 1 from distribution_staff s where s.distribution_id = field_hubs.distribution_id
    and s.user_id = field_hubs.user_id)
  and exists (select 1 from devices d where d.id = field_hubs.device_id and d.user_id = field_hubs.user_id
    and d.platform = 'android' and d.revoked_at is null and d.wipe_requested_at is null)
);
create policy owner_read on field_hubs for select to app_owner using (true);
