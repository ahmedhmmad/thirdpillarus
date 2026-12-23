-- The current hub can verify successful enrollments for its own distribution.
-- The field_hubs policy also requires country and staff assignment.
create policy hub_enrollment_reader on field_pin_enrollments for select to app_api using (
  enrolled_at is not null
  and exists (
    select 1 from field_hubs h
    where h.distribution_id = field_pin_enrollments.distribution_id
      and h.user_id = app.setting_uuid('app.user_id') and h.replaced_at is null
  )
);

-- Does an approval given with this supervisor's PIN on this phone still count? Asked when the handover reaches the server, also
-- by a hub that relays it, which cannot read the enrollments of other people's phones once it was replaced.
create function app.field_pin_approves(p_distribution uuid, p_device uuid, p_supervisor uuid) returns boolean
language sql stable security definer
set search_path = pg_catalog, pg_temp
as $$
  select app.field_supervisor(p_distribution, p_supervisor)
    and exists (select 1 from public.field_pin_enrollments e
      where e.distribution_id = p_distribution and e.device_id = p_device and e.supervisor_id = p_supervisor and e.enrolled_at is not null)
$$;
revoke all on function app.field_pin_approves(uuid, uuid, uuid) from public;
grant execute on function app.field_pin_approves(uuid, uuid, uuid) to app_api;
