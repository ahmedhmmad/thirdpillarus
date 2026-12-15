-- Distributions, items, stations, recipients, staff and funding (Phase 3b, Task 3).
-- Check lists copy DISTRIBUTION_STATUSES, FUND_RULES, RECIPIENT_UNITS, RECIPIENT_STATUSES, RECIPIENT_VIA and AID_KINDS in
-- packages/shared/src/schemas/distributions.ts.
--
-- Only `distributions` and `distribution_recipients` carry country_id. The other child tables are scoped through their
-- distribution (the policy subselect on distributions is itself under RLS), so a row can never name another country's one.
-- Nothing here is ever deleted: a waiting recipient who is taken off the list gets status 'removed'.

create table distribution_ref_counters (
  country_id uuid primary key references countries (id),
  next int not null default 1
);
revoke all on distribution_ref_counters from public, app_api, app_worker, app_hooks, app_migrator, app_public;

-- DST-GZ-0001: a per-country counter taken by upsert (the row lock serializes concurrent inserts); never reused.
create function app.next_distribution_ref(p_country uuid) returns text
language plpgsql security definer
set search_path = pg_catalog
as $$
declare
  v_code text;
  v_n int;
begin
  if not (p_country = any (app.staff_country_ids())) then
    raise exception 'country not in session scope' using errcode = '42501';
  end if;
  select code into v_code from public.countries where id = p_country;
  if v_code is null then
    raise exception 'unknown country %', p_country using errcode = 'P0002';
  end if;
  insert into public.distribution_ref_counters as c (country_id, next) values (p_country, 2)
  on conflict (country_id) do update set next = c.next + 1
  returning c.next - 1 into v_n;
  return 'DST-' || v_code || '-' || lpad(v_n::text, 4, '0');
end $$;
revoke all on function app.next_distribution_ref(uuid) from public;
grant execute on function app.next_distribution_ref(uuid) to app_api;

create table distributions (
  id uuid primary key default gen_random_uuid(),
  country_id uuid not null references countries (id),
  ref_code text not null unique,
  program_id uuid not null references programs (id),
  title text not null check (length(trim(title)) > 0),
  status text not null default 'pending' check (status in ('pending', 'scheduled', 'closed', 'cancelled')),
  date date not null,
  start_time time,
  end_time time,
  late_until date,
  location_id uuid not null,
  fund_rule text not null check (fund_rule in ('zakat_and_sadaqah', 'zakat_only', 'sadaqah_only')),
  funding_source text not null default 'pool' check (funding_source in ('pool', 'held_trust')),
  unit text not null default 'household' check (unit in ('household', 'person')),
  currency char(3) not null references currencies (code),
  disclaimer_en text,
  disclaimer_ar text,
  recipients_total integer not null default 0 check (recipients_total >= 0),
  recipients_collected integer not null default 0 check (recipients_collected >= 0),
  allocation_run integer not null default 1 check (allocation_run >= 1),
  closed_at timestamptz,
  closed_by uuid references users (id),
  closed_without_sheet boolean not null default false,
  reopened_at timestamptz,
  created_by uuid default app.setting_uuid('app.user_id'),
  created_at timestamptz not null default now(),
  check (late_until is null or late_until >= date),
  -- a held-trust distribution spends held zakat, so only Zakat only can use it
  check (funding_source <> 'held_trust' or fund_rule = 'zakat_only'),
  unique (id, country_id),
  foreign key (location_id, country_id) references locations (id, country_id)
);
create index distributions_list on distributions (country_id, date desc, id);
create index distributions_program on distributions (program_id);
create index distributions_location on distributions (location_id);

create table distribution_items (
  id uuid primary key default gen_random_uuid(),
  distribution_id uuid not null references distributions (id),
  kind text not null check (kind in ('cash', 'food_parcel', 'clothing_voucher', 'hygiene_kit', 'blankets', 'other_aid')),
  amount_minor bigint not null check (amount_minor > 0),
  item text,
  quantity integer check (quantity is null or quantity >= 1),
  unique (distribution_id, kind)
);

create table distribution_stations (
  id uuid primary key default gen_random_uuid(),
  distribution_id uuid not null references distributions (id),
  name text not null check (length(trim(name)) > 0),
  position integer not null check (position >= 1),
  unique (distribution_id, position),
  unique (id, distribution_id)
);

create table distribution_recipients (
  id uuid primary key default gen_random_uuid(),
  country_id uuid not null references countries (id),
  distribution_id uuid not null,
  household_id uuid not null,
  person_id uuid,
  station_id uuid not null,
  via text not null default 'listed' check (via in ('listed', 'override')),
  status text not null default 'waiting' check (status in ('waiting', 'collected', 'denied', 'absent', 'removed')),
  denied_reason text,
  added_by uuid default app.setting_uuid('app.user_id'),
  added_at timestamptz not null default now(),
  check (status <> 'denied' or denied_reason is not null),
  unique (id, country_id),
  unique nulls not distinct (distribution_id, household_id, person_id),
  foreign key (distribution_id, country_id) references distributions (id, country_id),
  foreign key (household_id, country_id) references households (id, country_id),
  foreign key (person_id, country_id) references persons (id, country_id),
  foreign key (station_id, distribution_id) references distribution_stations (id, distribution_id)
);
create index distribution_recipients_list on distribution_recipients (distribution_id, status, added_at, id);
create index distribution_recipients_household on distribution_recipients (household_id);

create table distribution_staff (
  id uuid primary key default gen_random_uuid(),
  distribution_id uuid not null references distributions (id),
  user_id uuid not null references users (id),
  unique (distribution_id, user_id)
);
create index distribution_staff_user on distribution_staff (user_id);

-- A funder with a budget in the distribution's currency. partner_id null is Third Pillar, the implicit last funder that
-- covers the rest: no budget, no fund of its own, position 1000, once per distribution.
create table distribution_funding (
  id uuid primary key default gen_random_uuid(),
  distribution_id uuid not null references distributions (id),
  partner_id uuid references partners (id),
  budget_minor bigint check (budget_minor is null or budget_minor >= 0),
  fund text check (fund in ('zakat', 'sadaqah')),
  position integer not null check (position >= 1),
  unique (distribution_id, position),
  check (partner_id is not null or (budget_minor is null and fund is null and position = 1000)),
  check (partner_id is null or (fund is not null and position < 1000))
);
create unique index distribution_funding_third_pillar on distribution_funding (distribution_id) where partner_id is null;
create index distribution_funding_partner on distribution_funding (partner_id) where partner_id is not null;

-- ---- triggers
-- A new distribution gets its default station and the Third Pillar funding row.
create function app.distribution_defaults() returns trigger
language plpgsql
set search_path = pg_catalog
as $$
begin
  insert into public.distribution_stations (distribution_id, name, position) values (new.id, 'Main station', 1);
  insert into public.distribution_funding (distribution_id, partner_id, budget_minor, fund, position)
  values (new.id, null, null, null, 1000);
  return new;
end $$;
create trigger distributions_defaults after insert on distributions
  for each row execute function app.distribution_defaults();

-- Recipients: not on a closed or cancelled distribution (nor revived there); person_id exactly when the unit is person,
-- and that person belongs to the recipient's household; the station defaults to the first one. The keys are immutable.
create function app.distribution_recipient_guard() returns trigger
language plpgsql
set search_path = pg_catalog
as $$
declare
  d public.distributions;
begin
  if tg_op = 'UPDATE' then
    if new.distribution_id <> old.distribution_id or new.household_id <> old.household_id
       or new.person_id is distinct from old.person_id or new.country_id <> old.country_id then
      raise exception 'a recipient cannot move to another distribution, household or person' using errcode = '23514';
    end if;
  end if;
  select * into d from public.distributions where id = new.distribution_id;
  if not found then
    raise exception 'distribution not found' using errcode = '23503';
  end if;
  if tg_op = 'INSERT' or (old.status = 'removed' and new.status <> 'removed') then
    if d.status in ('closed', 'cancelled') then
      raise exception 'recipients cannot be added to a % distribution', d.status using errcode = '23514';
    end if;
  end if;
  if tg_op = 'INSERT' then
    if (d.unit = 'person') <> (new.person_id is not null) then
      raise exception 'person_id is set exactly when the distribution unit is person' using errcode = '23514';
    end if;
    if new.person_id is not null and not exists (
         select 1 from public.persons p where p.id = new.person_id and p.household_id = new.household_id) then
      raise exception 'the person does not belong to the recipient household' using errcode = '23514';
    end if;
    if new.station_id is null then
      select s.id into new.station_id from public.distribution_stations s
       where s.distribution_id = new.distribution_id order by s.position limit 1;
    end if;
  end if;
  return new;
end $$;
create trigger distribution_recipients_guard before insert or update on distribution_recipients
  for each row execute function app.distribution_recipient_guard();

-- Unit and items are fixed once a recipient exists or the distribution is no longer pending.
create function app.distribution_unit_guard() returns trigger
language plpgsql
set search_path = pg_catalog
as $$
begin
  if new.unit is distinct from old.unit then
    if old.status <> 'pending' or exists (select 1 from public.distribution_recipients r where r.distribution_id = old.id) then
      raise exception 'the unit cannot change once a recipient exists or after the distribution is scheduled' using errcode = '23514';
    end if;
  end if;
  return new;
end $$;
create trigger distributions_unit_guard before update on distributions
  for each row execute function app.distribution_unit_guard();

create function app.distribution_item_guard() returns trigger
language plpgsql
set search_path = pg_catalog
as $$
declare
  v_status text;
begin
  select status into v_status from public.distributions where id = coalesce(new.distribution_id, old.distribution_id);
  if v_status is distinct from 'pending'
     or exists (select 1 from public.distribution_recipients r where r.distribution_id = coalesce(new.distribution_id, old.distribution_id)) then
    raise exception 'items cannot change once a recipient exists or after the distribution is scheduled' using errcode = '23514';
  end if;
  return coalesce(new, old);
end $$;
create trigger distribution_items_guard before insert or update or delete on distribution_items
  for each row execute function app.distribution_item_guard();

-- ---- RLS and grants
alter table distributions enable row level security;
alter table distributions force row level security;
create policy country_scope on distributions for all to app_api
  using (country_id = any (((select app.staff_country_ids())::uuid[])))
  with check (country_id = any (((select app.staff_country_ids())::uuid[])));
create policy owner_read on distributions for select to app_owner using (true);

alter table distribution_recipients enable row level security;
alter table distribution_recipients force row level security;
create policy country_scope on distribution_recipients for all to app_api
  using (country_id = any (((select app.staff_country_ids())::uuid[])))
  with check (country_id = any (((select app.staff_country_ids())::uuid[])));
create policy owner_read on distribution_recipients for select to app_owner using (true);

do $$
declare t text;
begin
  foreach t in array array['distribution_items', 'distribution_stations', 'distribution_staff', 'distribution_funding'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    -- scoped through the parent: distributions is under RLS itself
    execute format($p$create policy country_scope on %I for all to app_api
      using (distribution_id in (select d.id from distributions d))
      with check (distribution_id in (select d.id from distributions d))$p$, t);
    execute format('create policy owner_read on %I for select to app_owner using (true)', t);
  end loop;
end $$;

revoke all on distributions, distribution_items, distribution_stations, distribution_recipients, distribution_staff,
  distribution_funding from app_api, app_worker, app_hooks, app_migrator, app_public;
grant select, insert, update on distributions, distribution_recipients, distribution_funding to app_api;
grant select, insert on distribution_items, distribution_stations to app_api;
-- the assigned-staff list of a held-trust distribution is replaced as a set
grant select, insert, delete on distribution_staff to app_api;

-- ---- assistance events: which distribution and collection an event came from
alter table assistance_events
  add column distribution_id uuid references distributions (id),
  add column collection_id uuid,
  -- one collection writes one event per item
  add column distribution_item_id uuid references distribution_items (id),
  add constraint assistance_events_collection_item unique (collection_id, distribution_item_id),
  add constraint assistance_events_distribution_source
    check ((source = 'distribution') = (distribution_id is not null and collection_id is not null and distribution_item_id is not null)
           and (source = 'distribution' or (distribution_id is null and collection_id is null and distribution_item_id is null)));
create index assistance_events_collection on assistance_events (collection_id) where collection_id is not null;
create index assistance_events_distribution on assistance_events (distribution_id) where distribution_id is not null;

-- The insert guard (3a, as replaced in 0032), replaced again: a distribution event names its distribution and collection, any other source names neither.
-- (The same rule is a table check; the guard gives the clearer message first.)
create or replace function app.assistance_event_insert_guard() returns trigger
language plpgsql
set search_path = pg_catalog
as $$
declare
  v_user uuid := app.setting_uuid('app.user_id');
begin
  if v_user is null then
    raise exception 'an assistance event needs the logging user (app.user_id is not set)' using errcode = '42501';
  end if;
  new.created_by := v_user;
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

select app.attach_audit('distributions');
select app.attach_audit('distribution_items');
select app.attach_audit('distribution_stations');
select app.attach_audit('distribution_recipients');
select app.attach_audit('distribution_staff');
select app.attach_audit('distribution_funding');
