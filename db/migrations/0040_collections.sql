-- Online collections, their reversals and the scan log (Phase 3b, Task 6).
-- One accepted collection per recipient: a partial unique index over (not duplicate, not reversed). `reversed` is set only
-- by app.mark_collection_reversed (definer), after the reversal service has written collection_reversals.
-- Nothing here is updated or deleted by app_api.

create table collection_events (
  -- made by the caller (a client UUID): repeating it returns the first result
  id uuid primary key,
  country_id uuid not null references countries (id),
  distribution_id uuid not null,
  recipient_id uuid not null,
  household_id uuid not null,
  -- the station where the aid was handed over (the recipient's own station unless another reason is given)
  station_id uuid not null,
  method text not null check (method in ('scan', 'manual')),
  mode text not null check (mode in ('online')),
  device_id uuid,
  staff_user_id uuid not null default app.setting_uuid('app.user_id') references users (id),
  device_time timestamptz not null,
  received_at timestamptz not null default now(),
  late boolean not null,
  -- a second collection by a recipient who had already collected: recorded, flagged, and sent to Needs review
  duplicate boolean not null default false,
  override_reason text,
  other_station_reason text,
  collected_by_person_id uuid not null,
  reversed boolean not null default false,
  check (not duplicate or override_reason is not null),
  unique (id, distribution_id),
  unique (id, country_id),
  foreign key (distribution_id, country_id) references distributions (id, country_id),
  foreign key (recipient_id, country_id) references distribution_recipients (id, country_id),
  foreign key (household_id, country_id) references households (id, country_id),
  foreign key (station_id, distribution_id) references distribution_stations (id, distribution_id),
  foreign key (collected_by_person_id, country_id) references persons (id, country_id)
);
create unique index collection_events_one_accepted on collection_events (recipient_id) where not duplicate and not reversed;
create index collection_events_distribution on collection_events (distribution_id, received_at, id);
create index collection_events_recipient on collection_events (recipient_id);
create index collection_events_duplicates on collection_events (country_id, received_at, id) where duplicate;

create table collection_reversals (
  id uuid primary key default gen_random_uuid(),
  country_id uuid not null references countries (id),
  collection_id uuid not null unique,
  reversal_event_ids uuid[] not null check (cardinality(reversal_event_ids) >= 1),
  reason text not null check (length(trim(reason)) > 0),
  created_by uuid not null default app.setting_uuid('app.user_id') references users (id),
  created_at timestamptz not null default now(),
  foreign key (collection_id, country_id) references collection_events (id, country_id)
);

-- Every attempt that was blocked or marked at the table, committed on its own even when the request fails.
create table scan_log (
  id uuid primary key default gen_random_uuid(),
  country_id uuid not null references countries (id),
  distribution_id uuid not null,
  household_id uuid,
  result text not null check (length(result) > 0),
  token_hash bytea check (token_hash is null or octet_length(token_hash) = 32),
  station_id uuid,
  staff_user_id uuid not null default app.setting_uuid('app.user_id') references users (id),
  reason text,
  created_at timestamptz not null default now(),
  foreign key (distribution_id, country_id) references distributions (id, country_id),
  foreign key (household_id, country_id) references households (id, country_id)
);
create index scan_log_distribution on scan_log (distribution_id, created_at, id);

-- Why an override-added recipient is on the list (the Needs review item shows it).
alter table distribution_recipients
  add column override_reason text check (override_reason in ('missed_when_built', 'newly_displaced', 'emergency_need', 'supervisor_instruction', 'other')),
  add column override_note text;

-- ---- triggers
-- Only the one definer path may change a collection, and only reversed false -> true.
create function app.collection_event_guard() returns trigger
language plpgsql
set search_path = pg_catalog
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'collection events are add-only' using errcode = '42501';
  end if;
  if (to_jsonb(new) - 'reversed') is distinct from (to_jsonb(old) - 'reversed') or old.reversed or not new.reversed then
    raise exception 'a collection event changes only by being reversed, through app.mark_collection_reversed' using errcode = '42501';
  end if;
  return new;
end $$;
create trigger collection_events_guard before update or delete on collection_events
  for each row execute function app.collection_event_guard();
create trigger collection_events_no_truncate before truncate on collection_events
  for each statement execute function app.assistance_refuse();
create trigger collection_reversals_immutable before update or delete on collection_reversals
  for each row execute function app.assistance_refuse();
create trigger collection_reversals_no_truncate before truncate on collection_reversals
  for each statement execute function app.assistance_refuse();
create trigger scan_log_immutable before update or delete on scan_log
  for each row execute function app.assistance_refuse();
create trigger scan_log_no_truncate before truncate on scan_log
  for each statement execute function app.assistance_refuse();

-- A duplicate collection marks the household as collected twice (never cleared here).
create function app.collection_collected_twice() returns trigger
language plpgsql security definer
set search_path = pg_catalog
as $$
begin
  if new.duplicate then
    update public.households set collected_twice = true where id = new.household_id and country_id = new.country_id and not collected_twice;
  end if;
  return new;
end $$;
create trigger collection_events_collected_twice after insert on collection_events
  for each row execute function app.collection_collected_twice();

-- ---- the reversal of a collection
-- Called by the reversal service once every event of the collection is reversed and collection_reversals has its row.
-- A first (not duplicate) collection puts its recipient back to waiting so a corrected collection can follow.
create function app.mark_collection_reversed(p_collection uuid) returns void
language plpgsql security definer
set search_path = pg_catalog
as $$
declare
  v_scope uuid[] := app.staff_country_ids();
  c public.collection_events;
begin
  select * into c from public.collection_events where id = p_collection for update;
  if not found or not (c.country_id = any (v_scope)) then
    raise exception 'collection % not found', p_collection using errcode = 'P0002';
  end if;
  if c.reversed then
    raise exception 'already_reversed: collection % is already reversed', p_collection using errcode = 'BR422';
  end if;
  if not exists (select 1 from public.collection_reversals r where r.collection_id = p_collection) then
    raise exception 'reversal_missing: no collection reversal row for %', p_collection using errcode = 'BR422';
  end if;
  if exists (select 1 from public.assistance_events e
              where e.collection_id = p_collection and e.reverses_event_id is null and e.status <> 'reversed') then
    raise exception 'reversal_missing: an event of collection % is not reversed', p_collection using errcode = 'BR422';
  end if;
  update public.collection_events set reversed = true where id = p_collection;
  if not c.duplicate then
    update public.distribution_recipients set status = 'waiting' where id = c.recipient_id and status = 'collected';
    update public.distributions set recipients_collected = greatest(recipients_collected - 1, 0) where id = c.distribution_id;
  end if;
end $$;
revoke all on function app.mark_collection_reversed(uuid) from public;
grant execute on function app.mark_collection_reversed(uuid) to app_api;

-- ---- RLS and grants
do $$
declare t text;
begin
  foreach t in array array['collection_events', 'collection_reversals', 'scan_log'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format($p$create policy country_scope on %I for all to app_api
      using (country_id = any (((select app.staff_country_ids())::uuid[])))
      with check (country_id = any (((select app.staff_country_ids())::uuid[])))$p$, t);
    execute format('create policy owner_read on %I for select to app_owner using (true)', t);
    execute format('revoke all on %I from app_api, app_worker, app_hooks, app_migrator, app_public', t);
    execute format('grant select, insert on %I to app_api', t);
  end loop;
end $$;

select app.attach_audit('collection_events');
select app.attach_audit('collection_reversals');
select app.attach_audit('scan_log');

-- ---- an event belongs to the distribution of its collection and item
-- (a composite foreign key: the item and the collection must both be of the event's own distribution)
alter table distribution_items add constraint distribution_items_id_distribution unique (id, distribution_id);
alter table assistance_events
  add constraint assistance_events_item_same_distribution
    foreign key (distribution_item_id, distribution_id) references distribution_items (id, distribution_id),
  add constraint assistance_events_collection_same_distribution
    foreign key (collection_id, distribution_id) references collection_events (id, distribution_id);
-- unique (collection_id, distribution_item_id) already serves lookups by collection
drop index assistance_events_collection;

-- The definer functions run as app_owner, which FORCE RLS also binds.
create policy owner_update on collection_events for update to app_owner using (true) with check (true);
create policy owner_update on distribution_recipients for update to app_owner using (true) with check (true);
create policy owner_update on distributions for update to app_owner using (true) with check (true);

-- ---- Needs review notice: a family was added at the table (override)
-- The notice carries ids only (distribution and recipient), never a name. It goes to the country's Country Managers
-- (role country_manager or system_admin, or the approve_overrides permission granted and not revoked), not to the actor.
alter table staff_notifications drop constraint staff_notifications_kind_check;
alter table staff_notifications add constraint staff_notifications_kind_check check (kind in ('zakat_changes', 'override_added'));

create function app.notify_override_added(p_distribution uuid, p_recipient uuid) returns integer
language plpgsql security definer
set search_path = pg_catalog
as $$
declare
  v_country uuid;
  v_actor uuid := app.setting_uuid('app.user_id');
  v_n integer;
begin
  select r.country_id into v_country from public.distribution_recipients r
   where r.id = p_recipient and r.distribution_id = p_distribution and r.via = 'override';
  if v_country is null or not (v_country = any (app.staff_country_ids())) then
    raise exception 'override recipient not found' using errcode = 'P0002';
  end if;
  insert into public.staff_notifications (user_id, country_id, kind, payload)
  select u.id, v_country, 'override_added', jsonb_build_object('distributionId', p_distribution, 'recipientId', p_recipient)
  from public.users u
  where u.deactivated_at is null and u.id is distinct from v_actor
    and (
      exists (select 1 from public.user_country_roles cr where cr.user_id = u.id and cr.country_id = v_country and cr.role in ('country_manager', 'system_admin'))
      or exists (select 1 from public.user_permission_overrides o where o.user_id = u.id and o.country_id = v_country and o.permission = 'approve_overrides' and o.effect = 'grant')
    )
    and not exists (select 1 from public.user_permission_overrides o where o.user_id = u.id and o.country_id = v_country and o.permission = 'approve_overrides' and o.effect = 'revoke');
  get diagnostics v_n = row_count;
  return v_n;
end $$;
revoke all on function app.notify_override_added(uuid, uuid) from public;
grant execute on function app.notify_override_added(uuid, uuid) to app_api;
