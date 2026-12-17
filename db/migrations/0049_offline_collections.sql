-- Offline handovers (Phase 3c, Task 6): what a collection made on a phone carries, and the batches that delivered it.
--
-- 1. collection_events may be mode 'offline' and records how the family acknowledged (receipt), the hash of the scanned token and the
--    eligibility id the phone showed (both evidence only: the server decides on the distribution date), whether the phone's clock was
--    far from the server's (clock_gap, call 9) and the batch that brought it. Order always follows received_at (the server's time).
-- 2. sync_batches: one row per batch id, written once on first receipt (who sent it, from which phone, how many items). A batch sent
--    again runs every item again: each item is idempotent by its own UUID, so accepted items answer as replays and rejected ones are retried.
-- 3. app.field_sync_device: what the sync needs about the phone a batch comes from (owner, revoked) and its owner (deactivated),
--    readable by whoever sends the queue: the owner, or someone who may administer the owner's devices (app.can_manage_device_user).
--    For anyone else it returns nothing, so a phone's id never gives away who owns it.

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
  item_count integer not null check (item_count > 0)
);
create index sync_batches_device on sync_batches (device_id, received_at);

alter table sync_batches enable row level security;
alter table sync_batches force row level security;
create policy sender_read on sync_batches for select to app_api using (user_id = app.setting_uuid('app.user_id'));
create policy sender_insert on sync_batches for insert to app_api with check (user_id = app.setting_uuid('app.user_id'));
create policy owner_all on sync_batches for all to app_owner using (true) with check (true);
revoke all on sync_batches from app_api, app_worker, app_hooks, app_migrator, app_public;
grant select, insert on sync_batches to app_api;

create function app.field_sync_device(p_device uuid)
returns table (owner_id uuid, owner_name text, revoked boolean, owner_deactivated boolean)
language sql stable security definer
set search_path = pg_catalog
as $$
  select d.user_id, coalesce(u.name_en, u.email), d.revoked_at is not null or d.wiped_at is not null, u.deactivated_at is not null
  from public.devices d join public.users u on u.id = d.user_id
  where d.id = p_device and app.setting_uuid('app.user_id') is not null
    and (d.user_id = app.setting_uuid('app.user_id') or app.can_manage_device_user(d.user_id))
$$;
revoke all on function app.field_sync_device(uuid) from public;
grant execute on function app.field_sync_device(uuid) to app_api;

select app.attach_audit('sync_batches');

-- Events keep their original staff member (plan call 10): an event of a collection that arrived in a sync batch sent by the session user
-- takes the collection's staff member as its author, so a Country Manager sending someone's queue does not become the author of it.
-- Who sent it is on the batch and in the audit trail. Every other event is authored by the session user, as before.
create or replace function app.assistance_event_insert_guard() returns trigger
language plpgsql
set search_path = pg_catalog
as $$
declare
  v_user uuid := app.setting_uuid('app.user_id');
  v_author uuid;
begin
  if v_user is null then
    raise exception 'an assistance event needs the logging user (app.user_id is not set)' using errcode = '42501';
  end if;
  new.created_by := v_user;
  if new.collection_id is not null then
    select ce.staff_user_id into v_author
      from public.collection_events ce join public.sync_batches b on b.id = ce.batch_id and b.user_id = v_user
     where ce.id = new.collection_id;
    if v_author is not null then
      new.created_by := v_author;
    end if;
  end if;
  if new.status <> 'recorded' then
    raise exception 'a new assistance event must be recorded' using errcode = '23514';
  end if;
  if new.currency <> 'USD' and new.flag_pending_rate <> (new.rate_id is null) then
    raise exception 'flag_pending_rate must be set exactly when rate_id is null' using errcode = '23514';
  end if;
  if new.source = 'distribution' and (new.distribution_id is null or new.collection_id is null or new.distribution_item_id is null) then
    raise exception 'a distribution event needs its distribution, collection and item' using errcode = '23514';
  end if;
  if new.source <> 'distribution' and (new.distribution_id is not null or new.collection_id is not null or new.distribution_item_id is not null) then
    raise exception 'only a distribution event may name a distribution, collection or item' using errcode = '23514';
  end if;
  return new;
end $$;
