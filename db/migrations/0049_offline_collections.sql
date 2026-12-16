-- Offline handovers (Phase 3c, Task 6): what a collection made on a phone carries, and the batches that delivered it.
--
-- 1. collection_events may be mode 'offline' and records how the family acknowledged (receipt), the hash of the scanned token and the
--    eligibility id the phone showed (both evidence only: the server decides on the distribution date), whether the phone's clock was
--    far from the server's (clock_gap, call 9) and the batch that brought it. Order always follows received_at (the server's time).
-- 2. sync_batches: one row per batch id, written once, holding the per-item result so a batch sent again returns the same answer
--    without applying anything. Items are applied one transaction each, before the row is completed.
-- 3. app.field_sync_device: what the sync needs about the phone a batch comes from (owner, revoked) and its owner (deactivated),
--    readable by whoever sends the queue (the owner, or a Country Manager who is not allowed to read the owner's rows directly).

alter table collection_events drop constraint collection_events_mode_check;
alter table collection_events add constraint collection_events_mode_check check (mode in ('online', 'offline'));
alter table collection_events
  add column receipt text check (receipt in ('signature', 'thumbprint', 'paper')),
  add column token_hash text check (token_hash ~ '^[0-9a-f]{64}$'),
  add column phone_eligibility_id uuid,
  add column clock_gap boolean not null default false,
  add column batch_id uuid;
create index collection_events_batch on collection_events (batch_id) where batch_id is not null;

create table sync_batches (
  id uuid primary key,
  device_id uuid not null references devices (id),
  -- who sent it (the owner of the phone, or a Country Manager sending for them)
  user_id uuid not null references users (id) default app.setting_uuid('app.user_id'),
  received_at timestamptz not null default now(),
  item_count integer not null check (item_count > 0),
  -- null while the items are being applied; set once, by app.finish_sync_batch
  results jsonb
);
create index sync_batches_device on sync_batches (device_id, received_at);

alter table sync_batches enable row level security;
alter table sync_batches force row level security;
create policy sender_read on sync_batches for select to app_api using (user_id = app.setting_uuid('app.user_id'));
create policy sender_insert on sync_batches for insert to app_api with check (user_id = app.setting_uuid('app.user_id'));
create policy owner_all on sync_batches for all to app_owner using (true) with check (true);
revoke all on sync_batches from app_api, app_worker, app_hooks, app_migrator, app_public;
grant select, insert on sync_batches to app_api;

-- Sets the result of the caller's own batch once; returns the stored result (the first writer's, when two requests raced).
create function app.finish_sync_batch(p_id uuid, p_results jsonb) returns jsonb
language plpgsql security definer
set search_path = pg_catalog
as $$
declare
  me uuid := app.setting_uuid('app.user_id');
  r jsonb;
begin
  if me is null then
    raise exception 'sign in first' using errcode = '42501';
  end if;
  update public.sync_batches set results = p_results where id = p_id and user_id = me and results is null;
  select b.results into r from public.sync_batches b where b.id = p_id and b.user_id = me;
  return coalesce(r, p_results);
end $$;
revoke all on function app.finish_sync_batch(uuid, jsonb) from public;
grant execute on function app.finish_sync_batch(uuid, jsonb) to app_api;

create function app.field_sync_device(p_device uuid)
returns table (owner_id uuid, owner_name text, revoked boolean, owner_deactivated boolean)
language sql stable security definer
set search_path = pg_catalog
as $$
  select d.user_id, coalesce(u.name_en, u.email), d.revoked_at is not null or d.wiped_at is not null, u.deactivated_at is not null
  from public.devices d join public.users u on u.id = d.user_id
  where d.id = p_device and app.setting_uuid('app.user_id') is not null
$$;
revoke all on function app.field_sync_device(uuid) from public;
grant execute on function app.field_sync_device(uuid) to app_api;

select app.attach_audit('sync_batches');
