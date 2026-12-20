-- Keep the old registration pinned until an enrolled supervisor confirms
-- the replacement. No second insert, even between release and takeover.
alter table field_hubs add column released_at timestamptz;
grant update (released_at, device_id, user_id, fingerprint, registered_at) on field_hubs to app_api;
create policy host_handoff on field_hubs for update to app_api using (
  country_id = any (((select app.staff_country_ids())::uuid[]))
  and (user_id = app.setting_uuid('app.user_id') or released_at is not null)
  and exists (select 1 from distribution_staff s where s.distribution_id = field_hubs.distribution_id
    and s.user_id = app.setting_uuid('app.user_id'))
) with check (
  user_id = app.setting_uuid('app.user_id')
  and country_id = any (((select app.staff_country_ids())::uuid[]))
  and exists (select 1 from devices d where d.id = field_hubs.device_id and d.user_id = field_hubs.user_id
    and d.platform = 'android' and d.revoked_at is null and d.wipe_requested_at is null)
);
