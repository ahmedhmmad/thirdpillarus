-- The registered hub can verify successful enrollments for its own distribution.
-- The field_hubs policy also requires country and staff assignment.
create policy hub_enrollment_reader on field_pin_enrollments for select to app_api using (
  enrolled_at is not null
  and exists (
    select 1 from field_hubs h
    where h.distribution_id = field_pin_enrollments.distribution_id
      and h.user_id = app.setting_uuid('app.user_id')
  )
);
