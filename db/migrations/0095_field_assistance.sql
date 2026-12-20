-- The receipt of a field log is part of the immutable event, so a lost
-- response is replayable even after the normal HTTP idempotency window.
alter table assistance_events
  add column field_device_id uuid references devices(id),
  add column field_digest text,
  add constraint field_log_origin check (
    num_nonnulls(field_device_id, field_digest) in (0,2)
  );
