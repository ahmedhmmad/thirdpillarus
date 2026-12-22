-- The online enrollment verifier is never included in a field package or audit payload.
create table field_supervisor_pins (
  country_id uuid not null,
  distribution_id uuid not null,
  supervisor_id uuid not null references users(id),
  salt bytea not null check (octet_length(salt) = 32),
  verifier bytea not null check (octet_length(verifier) = 32),
  primary key (distribution_id, supervisor_id),
  foreign key (distribution_id,country_id) references distributions(id,country_id)
);
create table field_pin_enrollments (
  distribution_id uuid not null,
  supervisor_id uuid not null,
  device_id uuid not null references devices(id),
  failures integer not null default 0 check (failures between 0 and 5),
  enrolled_at timestamptz,
  primary key (distribution_id,supervisor_id,device_id),
  foreign key (distribution_id,supervisor_id) references field_supervisor_pins(distribution_id,supervisor_id)
);
alter table field_supervisor_pins enable row level security;
alter table field_supervisor_pins force row level security;
alter table field_pin_enrollments enable row level security;
alter table field_pin_enrollments force row level security;
revoke all on field_supervisor_pins,field_pin_enrollments from app_api, app_worker, app_hooks, app_migrator, app_public;
grant select, insert on field_supervisor_pins,field_pin_enrollments to app_api;
grant update(failures,enrolled_at) on field_pin_enrollments to app_api;
create policy assigned on field_supervisor_pins for select to app_api using (
  country_id = any (((select app.staff_country_ids())::uuid[]))
  and exists (select 1 from distribution_staff s where s.distribution_id = field_supervisor_pins.distribution_id
    and s.user_id = app.setting_uuid('app.user_id'))
);
create policy self on field_supervisor_pins for insert to app_api with check (
  supervisor_id = app.setting_uuid('app.user_id')
  and country_id = any (((select app.staff_country_ids())::uuid[]))
  and exists (select 1 from distribution_staff s where s.distribution_id = field_supervisor_pins.distribution_id
    and s.user_id = field_supervisor_pins.supervisor_id)
);
create policy own on field_pin_enrollments for all to app_api using (
  exists (select 1 from devices d where d.id = field_pin_enrollments.device_id
    and d.user_id = app.setting_uuid('app.user_id') and d.revoked_at is null and d.wipe_requested_at is null)
  and exists (select 1 from field_supervisor_pins p where p.distribution_id = field_pin_enrollments.distribution_id
    and p.supervisor_id = field_pin_enrollments.supervisor_id)
);
