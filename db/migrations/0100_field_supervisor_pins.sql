-- A supervisor's PIN for one distribution. The verifier used to enroll a phone online is never in a field package or the audit log.
-- Wrong tries are counted twice: per phone (field_pin_enrollments, 5) and per PIN over all phones (field_supervisor_pins, 15), so
-- registering another phone gives no new tries. Replacing the PIN starts both again.
create table field_supervisor_pins (
  country_id uuid not null,
  distribution_id uuid not null,
  supervisor_id uuid not null references users(id),
  salt bytea not null check (octet_length(salt) = 32),
  verifier bytea not null check (octet_length(verifier) = 32),
  failures integer not null default 0 check (failures between 0 and 15),
  primary key (distribution_id, supervisor_id),
  foreign key (distribution_id,country_id) references distributions(id,country_id)
);
create table field_pin_enrollments (
  country_id uuid not null,
  distribution_id uuid not null,
  supervisor_id uuid not null,
  device_id uuid not null references devices(id),
  failures integer not null default 0 check (failures between 0 and 5),
  enrolled_at timestamptz,
  primary key (distribution_id,supervisor_id,device_id),
  foreign key (distribution_id,country_id) references distributions(id,country_id),
  foreign key (distribution_id,supervisor_id) references field_supervisor_pins(distribution_id,supervisor_id)
);
alter table field_supervisor_pins enable row level security;
alter table field_supervisor_pins force row level security;
alter table field_pin_enrollments enable row level security;
alter table field_pin_enrollments force row level security;
revoke all on field_supervisor_pins,field_pin_enrollments from app_api, app_worker, app_hooks, app_migrator, app_public;
grant select, insert on field_supervisor_pins,field_pin_enrollments to app_api;
grant update(failures) on field_supervisor_pins to app_api;
grant update(failures,enrolled_at) on field_pin_enrollments to app_api;
create policy assigned on field_supervisor_pins for select to app_api using (
  country_id = any (((select app.staff_country_ids())::uuid[]))
  and exists (select 1 from distribution_staff s where s.distribution_id = field_supervisor_pins.distribution_id
    and s.user_id = app.setting_uuid('app.user_id'))
);
create policy self on field_supervisor_pins for insert to app_api with check (
  supervisor_id = app.setting_uuid('app.user_id')
  and country_id = any (((select app.staff_country_ids())::uuid[]))
  and app.field_supervisor(distribution_id, supervisor_id)
);
-- whoever types the PIN on their phone is on the staff, not the supervisor themselves: they count the wrong tries (column grant above)
create policy counted on field_supervisor_pins for update to app_api using (
  country_id = any (((select app.staff_country_ids())::uuid[]))
  and exists (select 1 from distribution_staff s where s.distribution_id = field_supervisor_pins.distribution_id
    and s.user_id = app.setting_uuid('app.user_id'))
);
create policy own on field_pin_enrollments for all to app_api using (
  country_id = any (((select app.staff_country_ids())::uuid[]))
  and exists (select 1 from devices d where d.id = field_pin_enrollments.device_id
    and d.user_id = app.setting_uuid('app.user_id') and d.revoked_at is null and d.wipe_requested_at is null)
  and exists (select 1 from field_supervisor_pins p where p.distribution_id = field_pin_enrollments.distribution_id
    and p.supervisor_id = field_pin_enrollments.supervisor_id)
);
create policy owner_all on field_supervisor_pins for all to app_owner using (true) with check (true);
create policy owner_all on field_pin_enrollments for all to app_owner using (true) with check (true);
select app.attach_audit('field_supervisor_pins', array['salt', 'verifier']);
select app.attach_audit('field_pin_enrollments');

-- A supervisor replaces their own PIN. Every phone must enroll the new one, so all enrollments go, also those the caller cannot
-- see (other people's phones). False when they have no PIN for this distribution yet.
create function app.replace_field_pin(p_distribution uuid, p_salt bytea, p_verifier bytea) returns boolean
language plpgsql security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  me uuid := app.setting_uuid('app.user_id');
begin
  if not app.field_supervisor(p_distribution, me) then
    raise exception 'only an assigned supervisor can replace their own PIN' using errcode = '42501';
  end if;
  update public.field_supervisor_pins set salt = p_salt, verifier = p_verifier, failures = 0
   where distribution_id = p_distribution and supervisor_id = me;
  if not found then
    return false;
  end if;
  delete from public.field_pin_enrollments where distribution_id = p_distribution and supervisor_id = me;
  return true;
end $$;
revoke all on function app.replace_field_pin(uuid, bytea, bytea) from public;
grant execute on function app.replace_field_pin(uuid, bytea, bytea) to app_api;
