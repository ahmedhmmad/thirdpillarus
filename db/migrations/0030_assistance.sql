-- Assistance events (Phase 3a, Task 2): what was given, to whom, from which fund, and its USD value.
-- Check lists copy ASSISTANCE_TYPES, ASSISTANCE_METHODS, FUNDS, FUNDING_SOURCES and EVENT_FLAGS from
-- packages/shared/src/schemas/money.ts.
-- Events are add-only. The only post-save changes go through two definer functions:
--   app.resolve_event_flag  clears one attention flag (and, for pending_rate, sets the USD value once);
--   app.mark_event_reversed sets status recorded -> reversed (the reversal service, after inserting the reversal event).

-- ---- programs: one-off programs skip the enrollment check (plan call 4). Existing programs stay monthly.
alter table programs add column one_off boolean not null default false;

-- ---- wakalah scope uses (plan call 8; seed data, Sharia review needed). Every method is allowed, in_kind included.
-- The table forces RLS with a read-only owner policy, so the owner lifts FORCE for the seed and restores it.
alter table wakalah_scope_uses no force row level security;
insert into wakalah_scope_uses (scope, event_type, method)
select u.scope, u.event_type, m.method
from (values
  ('orphan', 'sponsorship_stipend'), ('orphan', 'monthly_cash'), ('orphan', 'education'), ('orphan', 'food_parcel'), ('orphan', 'winter_kit'),
  ('rent', 'rent'),
  ('school', 'education'),
  ('other', 'other')
) as u (scope, event_type)
cross join (values ('mobile_wallet'), ('cash'), ('bank_transfer'), ('voucher'), ('in_kind')) as m (method);
alter table wakalah_scope_uses force row level security;

-- ---- proof of delivery (plan call 17): a new document area 'assistance', readable without the medical permission.
alter table document_types drop constraint document_types_area_check;
alter table document_types add constraint document_types_area_check check (area in ('general', 'medical', 'assistance'));
alter table documents drop constraint documents_area_check;
alter table documents add constraint documents_area_check check (area in ('general', 'medical', 'assistance'));
-- Same rule as 0021, written so that only medical rows need app.can_medical.
drop policy country_scope on documents;
create policy country_scope on documents for all to app_api
  using (country_id = any (((select app.staff_country_ids())::uuid[])) and (area <> 'medical' or app.can_medical(country_id)))
  with check (country_id = any (((select app.staff_country_ids())::uuid[])) and (area <> 'medical' or app.can_medical(country_id)));
-- Seed rows are not business events: like earlier seed migrations, keep them out of the audit log.
alter table document_types disable trigger audit_row;
insert into document_types (name_en, name_ar, area) values ('Proof of Delivery', 'إثبات التسليم', 'assistance');
alter table document_types enable trigger audit_row;

-- ---- USD conversion: minor units x rate (numeric(20,10)) -> USD cents, half to even. The SQL twin of toUsdMinor
-- in packages/shared/src/money.ts (minor digits from the currencies table).
create function app.usd_minor(p_minor bigint, p_currency text, p_rate numeric) returns bigint
language plpgsql stable
set search_path = pg_catalog
as $$
declare
  v_digits int;
  v_div numeric;
  v_prod numeric;
  v_q numeric;
  v_rem numeric;
begin
  select c.minor_digits into v_digits from public.currencies c where c.code = p_currency;
  if v_digits is null then
    raise exception 'unknown currency %', p_currency using errcode = '22023';
  end if;
  if p_rate is null or p_rate <= 0 or p_rate <> round(p_rate, 10) then
    raise exception 'invalid rate %', p_rate using errcode = '22023';
  end if;
  -- |minor| (scale d) * rate (scale 10) has scale d + 10; the target scale is 2.
  v_prod := abs(p_minor)::numeric * (p_rate * 10000000000);
  v_div := 10::numeric ^ (v_digits + 8);
  v_q := div(v_prod, v_div);
  v_rem := v_prod - v_q * v_div;
  if v_rem * 2 > v_div or (v_rem * 2 = v_div and mod(v_q, 2) = 1) then
    v_q := v_q + 1;
  end if;
  return (case when p_minor < 0 then -v_q else v_q end)::bigint;
end $$;
revoke all on function app.usd_minor(bigint, text, numeric) from public;
grant execute on function app.usd_minor(bigint, text, numeric) to app_api, app_worker;

-- ---- assistance events
create table assistance_events (
  id uuid primary key default gen_random_uuid(),
  country_id uuid not null references countries (id),
  household_id uuid not null,
  -- the person the aid is for (every zakat check uses this person)
  person_id uuid not null,
  -- the household member who received it
  collected_by_person_id uuid not null,
  program_id uuid not null references programs (id),
  type text not null check (type in ('monthly_cash', 'food_parcel', 'rent', 'sponsorship_stipend', 'medical', 'education', 'winter_kit', 'other')),
  type_other text,
  method text not null check (method in ('mobile_wallet', 'cash', 'bank_transfer', 'voucher', 'in_kind')),
  item text,
  quantity integer check (quantity is null or quantity >= 1),
  -- in-kind aid: the declared value
  amount_minor bigint not null,
  currency char(3) not null references currencies (code),
  fund text not null check (fund in ('zakat', 'sadaqah')),
  funding_source text not null check (funding_source in ('pool', 'held_trust')),
  event_date date not null,
  eligibility_id uuid references zakat_eligibility_determinations (id),
  wakalah_id uuid references wakalah_authorizations (id),
  -- USD value, stored by id and by value when first calculated
  rate_id uuid references rates (id),
  usd_per_unit numeric(20,10),
  usd_amount_minor bigint,
  status text not null default 'recorded' check (status in ('recorded', 'reversed')),
  flag_pending_rate boolean not null default false,
  flag_needs_review boolean not null default false,
  flag_duplicate boolean not null default false,
  duplicate_reason text,
  -- a reversal event: negative amount, pointing at the event it reverses
  reverses_event_id uuid unique,
  reference text,
  notes text,
  proof_document_id uuid references documents (id),
  source text not null default 'web' check (source in ('web', 'distribution', 'device')),
  created_by uuid default app.setting_uuid('app.user_id'),
  created_at timestamptz not null default now(),
  check (amount_minor > 0 or reverses_event_id is not null),
  check (reverses_event_id is null or amount_minor < 0),
  check (funding_source <> 'held_trust' or fund = 'zakat'),
  check (fund <> 'zakat' or eligibility_id is not null or flag_needs_review),
  -- USD has an implicit rate of exactly 1 and no rates row; any other currency stores its rate by id and value, or none yet.
  check (case when currency = 'USD'
              then rate_id is null and usd_per_unit is not distinct from 1 and usd_amount_minor is not distinct from amount_minor and not flag_pending_rate
              else (rate_id is null) = (usd_amount_minor is null) and (rate_id is null) = (usd_per_unit is null) end),
  check (type <> 'other' or type_other is not null),
  check (method <> 'in_kind' or (item is not null and quantity is not null)),
  check (not flag_duplicate or duplicate_reason is not null),
  unique (id, country_id),
  foreign key (household_id, country_id) references households (id, country_id),
  foreign key (person_id, country_id) references persons (id, country_id),
  foreign key (collected_by_person_id, country_id) references persons (id, country_id),
  foreign key (reverses_event_id, country_id) references assistance_events (id, country_id)
);
create index assistance_events_person on assistance_events (country_id, person_id, event_date desc, id);
-- the duplicate soft check: same person, program and type within 30 days
create index assistance_events_dup on assistance_events (country_id, person_id, program_id, type, event_date);
create index assistance_events_flagged on assistance_events (country_id, created_at, id)
  where flag_pending_rate or flag_needs_review or flag_duplicate;
-- the pending-rate sweep: events waiting for a rate of this currency
create index assistance_events_pending_rate on assistance_events (currency, event_date) where flag_pending_rate;

create table event_resolutions (
  id uuid primary key default gen_random_uuid(),
  country_id uuid not null references countries (id),
  event_id uuid not null,
  flag text not null check (flag in ('pending_rate', 'needs_review', 'duplicate')),
  reason text not null check (length(trim(reason)) > 0),
  -- set when pending_rate was resolved: the USD value stored on the event
  usd_amount_minor bigint,
  rate_id uuid references rates (id),
  -- null when the worker resolved it
  resolved_by uuid default app.setting_uuid('app.user_id'),
  created_at timestamptz not null default now(),
  check ((rate_id is null) = (usd_amount_minor is null)),
  foreign key (event_id, country_id) references assistance_events (id, country_id)
);
create index event_resolutions_event on event_resolutions (country_id, event_id, created_at);

-- ---- guards
-- Insert: a new event is recorded, and (USD aside: the row check covers it) it is pending a rate exactly when it has none.
create function app.assistance_event_insert_guard() returns trigger
language plpgsql
set search_path = pg_catalog
as $$
begin
  if new.status <> 'recorded' then
    raise exception 'a new assistance event must be recorded' using errcode = '23514';
  end if;
  if new.currency <> 'USD' and new.flag_pending_rate <> (new.rate_id is null) then
    raise exception 'flag_pending_rate must be set exactly when rate_id is null' using errcode = '23514';
  end if;
  return new;
end $$;
create trigger assistance_events_insert_guard before insert on assistance_events
  for each row execute function app.assistance_event_insert_guard();

-- Update: only inside the definer functions, which set a transaction-local switch and reset it before returning.
-- app.flag_resolution = 'on': a flag true -> false; rate_id, usd_per_unit, usd_amount_minor null -> value, once.
-- app.reversal = 'on': status recorded -> reversed.
-- app_api has no UPDATE grant at all, so forging the switch gets it nowhere; this trigger binds every other role.
create function app.assistance_event_guard() returns trigger
language plpgsql
set search_path = pg_catalog
as $$
declare
  v_resolution boolean := coalesce(current_setting('app.flag_resolution', true), '') = 'on';
  v_reversal boolean := coalesce(current_setting('app.reversal', true), '') = 'on';
  v_flags_changed boolean;
  v_usd_changed boolean;
begin
  if tg_op = 'DELETE' then
    raise exception 'assistance events are add-only' using errcode = '42501';
  end if;
  if (to_jsonb(new) - array['flag_pending_rate', 'flag_needs_review', 'flag_duplicate', 'rate_id', 'usd_per_unit', 'usd_amount_minor', 'status'])
     is distinct from (to_jsonb(old) - array['flag_pending_rate', 'flag_needs_review', 'flag_duplicate', 'rate_id', 'usd_per_unit', 'usd_amount_minor', 'status']) then
    raise exception 'assistance events are add-only: only flags, the first USD value and status may change' using errcode = '42501';
  end if;
  v_flags_changed := (new.flag_pending_rate, new.flag_needs_review, new.flag_duplicate)
    is distinct from (old.flag_pending_rate, old.flag_needs_review, old.flag_duplicate);
  v_usd_changed := (new.rate_id, new.usd_per_unit, new.usd_amount_minor)
    is distinct from (old.rate_id, old.usd_per_unit, old.usd_amount_minor);
  if (v_flags_changed or v_usd_changed) and not v_resolution then
    raise exception 'flags and the USD value change only through app.resolve_event_flag' using errcode = '42501';
  end if;
  if (new.flag_pending_rate and not old.flag_pending_rate) or (new.flag_needs_review and not old.flag_needs_review)
     or (new.flag_duplicate and not old.flag_duplicate) then
    raise exception 'a flag can only be cleared' using errcode = '42501';
  end if;
  if v_usd_changed and (old.rate_id is not null or old.usd_per_unit is not null or old.usd_amount_minor is not null) then
    raise exception 'the USD value is set once' using errcode = '42501';
  end if;
  if new.status is distinct from old.status and not (v_reversal and old.status = 'recorded' and new.status = 'reversed') then
    raise exception 'status changes only recorded -> reversed, through app.mark_event_reversed' using errcode = '42501';
  end if;
  return new;
end $$;
create trigger assistance_events_guard before update or delete on assistance_events
  for each row execute function app.assistance_event_guard();

create function app.assistance_refuse() returns trigger
language plpgsql
set search_path = pg_catalog
as $$
begin
  raise exception '% is add-only (% not permitted)', tg_table_name, tg_op using errcode = '42501';
end $$;
create trigger assistance_events_no_truncate before truncate on assistance_events
  for each statement execute function app.assistance_refuse();
create trigger event_resolutions_immutable before update or delete on event_resolutions
  for each row execute function app.assistance_refuse();
create trigger event_resolutions_no_truncate before truncate on event_resolutions
  for each statement execute function app.assistance_refuse();

-- ---- RLS and grants
do $$
declare t text;
begin
  foreach t in array array['assistance_events', 'event_resolutions'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format($p$create policy country_scope on %I for all to app_api, app_public
      using (country_id = any (((select app.staff_country_ids())::uuid[])))
      with check (country_id = any (((select app.staff_country_ids())::uuid[])))$p$, t);
    execute format('create policy owner_read on %I for select to app_owner using (true)', t);
    execute format('revoke all on %I from app_api, app_worker, app_hooks, app_migrator, app_public', t);
  end loop;
end $$;
-- The definer functions run as app_owner, which FORCE RLS also binds.
create policy owner_update on assistance_events for update to app_owner using (true) with check (true);
create policy owner_insert on event_resolutions for insert to app_owner with check (true);
grant select, insert on assistance_events to app_api;
-- Resolution rows are written only by app.resolve_event_flag.
grant select on event_resolutions to app_api;

-- ---- the definer functions
-- The logic of a flag resolution. No grants: only the definer wrappers call it (app.resolve_event_flag for the API; Task 8
-- adds a worker-only sweep wrapper). p_actor is the user who resolved it, null for the worker.
create function app.resolve_event_flag_internal(p_event uuid, p_flag text, p_reason text, p_actor uuid) returns void
language plpgsql security definer
set search_path = pg_catalog
as $$
declare
  e public.assistance_events;
  v_rate_id uuid;
  v_rate numeric;
  v_usd bigint;
begin
  if p_flag is null or p_flag not in ('pending_rate', 'needs_review', 'duplicate') then
    raise exception 'invalid_flag: unknown flag %', p_flag using errcode = 'BR422';
  end if;
  if p_reason is null or length(trim(p_reason)) = 0 then
    raise exception 'reason_required: a reason is required' using errcode = 'BR422';
  end if;
  select * into e from public.assistance_events where id = p_event for update;
  if not found then
    raise exception 'assistance event % not found', p_event using errcode = 'P0002';
  end if;
  if not (case p_flag when 'pending_rate' then e.flag_pending_rate
                      when 'needs_review' then e.flag_needs_review
                      else e.flag_duplicate end) then
    raise exception 'flag_not_set: flag not set: % on event %', p_flag, p_event using errcode = 'BR422';
  end if;

  if p_flag = 'pending_rate' then
    -- Same rule as RatesService.latestConfirmed for a global currency rate: the latest confirmed rate on or before the
    -- event date, a row replaced by a confirmed correction does not count.
    select r.id, r.usd_per_unit into v_rate_id, v_rate from public.rates r
     where r.currency = e.currency and r.country_id is null and r.status = 'confirmed' and r.rate_date <= e.event_date
       and not exists (select 1 from public.rates s where s.supersedes_id = r.id and s.status = 'confirmed')
     order by r.rate_date desc, r.created_at desc limit 1;
    if v_rate_id is null then
      raise exception 'no_rate: no confirmed % rate on or before %', e.currency, e.event_date using errcode = 'BR422';
    end if;
    v_usd := app.usd_minor(e.amount_minor, e.currency, v_rate);
  end if;

  perform set_config('app.flag_resolution', 'on', true);
  update public.assistance_events set
    flag_pending_rate = case when p_flag = 'pending_rate' then false else flag_pending_rate end,
    flag_needs_review = case when p_flag = 'needs_review' then false else flag_needs_review end,
    flag_duplicate = case when p_flag = 'duplicate' then false else flag_duplicate end,
    rate_id = coalesce(v_rate_id, rate_id),
    usd_per_unit = coalesce(v_rate, usd_per_unit),
    usd_amount_minor = coalesce(v_usd, usd_amount_minor)
  where id = p_event;
  perform set_config('app.flag_resolution', 'off', true);

  insert into public.event_resolutions (country_id, event_id, flag, reason, usd_amount_minor, rate_id, resolved_by)
  values (e.country_id, p_event, p_flag, p_reason, v_usd, v_rate_id, p_actor);
  perform app.audit_business('event_flag_cleared', p_reason, jsonb_build_object(
    'countryId', e.country_id, 'eventId', p_event, 'flag', p_flag,
    'usdAmountMinor', v_usd::text, 'rateId', v_rate_id, 'resolvedBy', p_actor));
end $$;
revoke all on function app.resolve_event_flag_internal(uuid, text, text, uuid) from public;

-- The API entry point: the event must be in the session's country scope (an empty scope is refused).
create function app.resolve_event_flag(p_event uuid, p_flag text, p_reason text) returns void
language plpgsql security definer
set search_path = pg_catalog
as $$
declare
  v_scope uuid[] := app.staff_country_ids();
  v_country uuid;
begin
  select e.country_id into v_country from public.assistance_events e where e.id = p_event;
  if cardinality(v_scope) = 0 or v_country is null or not (v_country = any (v_scope)) then
    raise exception 'assistance event % is not in your countries', p_event using errcode = '42501';
  end if;
  perform app.resolve_event_flag_internal(p_event, p_flag, p_reason, app.setting_uuid('app.user_id'));
end $$;
revoke all on function app.resolve_event_flag(uuid, text, text) from public;
grant execute on function app.resolve_event_flag(uuid, text, text) to app_api;

-- Called only by the reversal service, after it inserts the reversal event in the same transaction: the reversal row
-- (negated amount, pointing at this event) must exist, and a reversal row cannot itself be reversed.
create function app.mark_event_reversed(p_event uuid) returns void
language plpgsql security definer
set search_path = pg_catalog
as $$
declare
  v_scope uuid[] := app.staff_country_ids();
  e public.assistance_events;
begin
  select * into e from public.assistance_events where id = p_event for update;
  if not found or not (e.country_id = any (v_scope)) then
    raise exception 'assistance event % not found', p_event using errcode = 'P0002';
  end if;
  if e.status <> 'recorded' then
    raise exception 'already_reversed: event % is already reversed', p_event using errcode = 'BR422';
  end if;
  if e.reverses_event_id is not null then
    raise exception 'reversal_not_reversible: event % is itself a reversal', p_event using errcode = 'BR422';
  end if;
  if not exists (select 1 from public.assistance_events r where r.reverses_event_id = p_event and r.amount_minor = -e.amount_minor) then
    raise exception 'reversal_missing: no reversal event for %', p_event using errcode = 'BR422';
  end if;
  perform set_config('app.reversal', 'on', true);
  update public.assistance_events set status = 'reversed' where id = p_event;
  perform set_config('app.reversal', 'off', true);
end $$;
revoke all on function app.mark_event_reversed(uuid) from public;
grant execute on function app.mark_event_reversed(uuid) to app_api;

select app.attach_audit('assistance_events');
select app.attach_audit('event_resolutions');
