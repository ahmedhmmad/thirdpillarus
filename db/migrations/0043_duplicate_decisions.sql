-- Collected-twice review (Phase 3b, Task 10): the decision on a duplicate collection, the acknowledgement of an override
-- recipient, and households.flagged_fraud_at. Insert and select only for app_api; the household flag is set by a definer.

alter table households add column flagged_fraud_at timestamptz;

-- One decision per duplicate collection. outcome and reason are separate: the outcome says what happens to the aid, the
-- reason says why it happened. A moved or reversed duplicate links the 3a reversal request(s) and the sadaqah event(s)
-- it created (the single columns hold the first, the arrays all of them, in item order).
create table duplicate_decisions (
  id uuid primary key default gen_random_uuid(),
  country_id uuid not null references countries (id),
  collection_id uuid not null unique,
  outcome text not null check (outcome in ('keep_as_recorded', 'move_to_sadaqah', 'reverse')),
  reason text check (reason is null or reason in ('staff_error', 'fraud', 'other')),
  note text,
  decided_by uuid not null default app.setting_uuid('app.user_id') references users (id),
  decided_at timestamptz not null default now(),
  reversal_request_id uuid references reversal_requests (id),
  reversal_request_ids uuid[] not null default '{}',
  sadaqah_event_id uuid,
  sadaqah_event_ids uuid[] not null default '{}',
  check (outcome = 'keep_as_recorded' or reason is not null),
  check (reason is distinct from 'other' or (note is not null and length(trim(note)) >= 5)),
  check (outcome <> 'keep_as_recorded' or (reversal_request_id is null and sadaqah_event_id is null)),
  check (outcome = 'move_to_sadaqah' or sadaqah_event_id is null),
  check ((reversal_request_id is null) = (cardinality(reversal_request_ids) = 0)),
  check ((sadaqah_event_id is null) = (cardinality(sadaqah_event_ids) = 0)),
  foreign key (collection_id, country_id) references collection_events (id, country_id),
  foreign key (sadaqah_event_id, country_id) references assistance_events (id, country_id)
);

-- The decider is not the staff member who made the override, and the collection is a duplicate (also checked by the API,
-- which gives the clear refusals; this holds for any other writer).
create function app.duplicate_decision_guard() returns trigger
language plpgsql
set search_path = pg_catalog
as $$
declare
  c record;
begin
  -- the decider is the session user, whatever the insert says
  new.decided_by := app.setting_uuid('app.user_id');
  select ce.duplicate, ce.staff_user_id into c from public.collection_events ce where ce.id = new.collection_id;
  if not found then
    raise exception 'collection % not found', new.collection_id using errcode = 'P0002';
  end if;
  if not c.duplicate then
    raise exception 'not_a_duplicate: collection % is not a second collection', new.collection_id using errcode = 'BR409';
  end if;
  if new.decided_by = c.staff_user_id then
    raise exception 'own_entry: you made this override, so another Country Manager must decide it' using errcode = 'BR403';
  end if;
  return new;
end $$;
create trigger duplicate_decisions_guard before insert on duplicate_decisions
  for each row execute function app.duplicate_decision_guard();
create trigger duplicate_decisions_immutable before update or delete on duplicate_decisions
  for each row execute function app.assistance_refuse();
create trigger duplicate_decisions_no_truncate before truncate on duplicate_decisions
  for each statement execute function app.assistance_refuse();

-- A Country Manager looked at an override-added recipient (the Needs review item) and saw it was in order.
create table override_acks (
  id uuid primary key default gen_random_uuid(),
  country_id uuid not null references countries (id),
  recipient_id uuid not null unique,
  acked_by uuid not null default app.setting_uuid('app.user_id') references users (id),
  acked_at timestamptz not null default now(),
  foreign key (recipient_id, country_id) references distribution_recipients (id, country_id)
);
create trigger override_acks_immutable before update or delete on override_acks
  for each row execute function app.assistance_refuse();
create trigger override_acks_no_truncate before truncate on override_acks
  for each statement execute function app.assistance_refuse();

do $$
declare t text;
begin
  foreach t in array array['duplicate_decisions', 'override_acks'] loop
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
select app.attach_audit('duplicate_decisions');
select app.attach_audit('override_acks');

-- ---- the household flag (reason fraud)
-- app_api may update households, so the flag is guarded: it changes only while the definer owner runs (app.flag_household_fraud), and only from null.
create function app.household_fraud_guard() returns trigger
language plpgsql
set search_path = pg_catalog
as $$
begin
  if new.flagged_fraud_at is distinct from old.flagged_fraud_at
     and (current_user <> 'app_owner' or old.flagged_fraud_at is not null) then
    raise exception 'flagged_fraud_at is set once, through app.flag_household_fraud' using errcode = '42501';
  end if;
  return new;
end $$;
create trigger households_fraud_guard before update on households
  for each row execute function app.household_fraud_guard();

-- Sets flagged_fraud_at once (the first time stays); the household must be in the session's countries.
create function app.flag_household_fraud(p_household uuid) returns boolean
language plpgsql security definer
set search_path = pg_catalog
as $$
declare
  v_scope uuid[] := app.staff_country_ids();
  h public.households;
begin
  select * into h from public.households where id = p_household for update;
  if not found or not (h.country_id = any (v_scope)) then
    raise exception 'household % not found', p_household using errcode = 'P0002';
  end if;
  if h.flagged_fraud_at is not null then
    return false;
  end if;
  update public.households set flagged_fraud_at = now() where id = p_household;
  perform app.audit_business('household_flagged_fraud', 'collected twice: decided as fraud', jsonb_build_object('countryId', h.country_id, 'householdId', p_household));
  return true;
end $$;
revoke all on function app.flag_household_fraud(uuid) from public;
grant execute on function app.flag_household_fraud(uuid) to app_api;
