-- NULL identifies an ordinary session. A restricted session never has an
-- empty scope. Only opaque pending item identifiers are retained here.
alter table sessions add column queue_items uuid[] check (
  queue_items is null or (device_id is not null and cardinality(queue_items) between 1 and 1000)
);

create table field_queue_audit (
  session_id uuid primary key,
  user_id uuid not null references users(id),
  device_id uuid not null references devices(id),
  opened_at timestamptz not null,
  item_count integer not null check (item_count between 1 and 1000)
);
revoke all on field_queue_audit from public, app_api, app_worker, app_hooks, app_public;
grant insert on field_queue_audit to app_api;
