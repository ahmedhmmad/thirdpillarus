-- Idempotency keys for @Idempotent() routes (migration 0006 is reserved for rates; the
-- runner applies files in name order and tolerates the gap).
-- Scoped per user (not per country): RLS compares user_id to the session's app.user_id.
create table idempotency_keys (
  user_id uuid not null,
  key text not null,
  request_sha256 text not null,
  status_code int not null,
  response jsonb,
  created_at timestamptz not null default now(),
  primary key (user_id, key)
);
create index idempotency_keys_created_at on idempotency_keys (created_at);

alter table idempotency_keys enable row level security;
alter table idempotency_keys force row level security;
create policy own_user on idempotency_keys for all to app_api
  using (user_id = app.setting_uuid('app.user_id'))
  with check (user_id = app.setting_uuid('app.user_id'));
grant select, insert, update on idempotency_keys to app_api;

-- Retention: rows older than 7 days. The worker calls this on a schedule.
create function app.purge_idempotency_keys() returns bigint
language plpgsql security definer
set search_path = pg_catalog, public
as $$
declare n bigint;
begin
  delete from public.idempotency_keys where created_at < now() - interval '7 days';
  get diagnostics n = row_count;
  return n;
end $$;
revoke all on function app.purge_idempotency_keys() from public;
grant execute on function app.purge_idempotency_keys() to app_worker;

-- FORCE RLS applies to the owner too, so the definer purge needs an explicit delete policy.
create policy purge_expired on idempotency_keys for delete to app_owner
  using (created_at < now() - interval '7 days');
create policy purge_expired_read on idempotency_keys for select to app_owner
  using (created_at < now() - interval '7 days');
