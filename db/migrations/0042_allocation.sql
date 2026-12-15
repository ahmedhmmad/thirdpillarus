-- Partner allocation stored at close (Phase 3b, Task 9; the brief called this 0041, which Task 8 took).
-- One row per assistance event placed with a funder, per allocation run. Closing writes the rows for the current
-- distributions.allocation_run; reopening bumps the run and the next close writes a new run. Nothing is updated or deleted,
-- so earlier runs stay as history and the partner snapshot reads only the run of a closed distribution.

alter table distribution_funding add constraint distribution_funding_id_distribution unique (id, distribution_id);
alter table assistance_events add constraint assistance_events_id_distribution unique (id, distribution_id);

create table distribution_allocations (
  id uuid primary key default gen_random_uuid(),
  country_id uuid not null references countries (id),
  distribution_id uuid not null,
  run_no integer not null check (run_no >= 1),
  funding_id uuid not null,
  household_id uuid not null,
  event_id uuid not null,
  -- the event's amount in the distribution currency at close
  amount_minor bigint not null check (amount_minor > 0),
  created_at timestamptz not null default now(),
  unique (run_no, event_id),
  foreign key (distribution_id, country_id) references distributions (id, country_id),
  foreign key (funding_id, distribution_id) references distribution_funding (id, distribution_id),
  foreign key (household_id, country_id) references households (id, country_id),
  foreign key (event_id, distribution_id) references assistance_events (id, distribution_id)
);
create index distribution_allocations_run on distribution_allocations (distribution_id, run_no, funding_id);
create index distribution_allocations_funding on distribution_allocations (funding_id);

alter table distribution_allocations enable row level security;
alter table distribution_allocations force row level security;
create policy country_scope on distribution_allocations for all to app_api
  using (country_id = any (((select app.staff_country_ids())::uuid[])))
  with check (country_id = any (((select app.staff_country_ids())::uuid[])));
create policy owner_read on distribution_allocations for select to app_owner using (true);

revoke all on distribution_allocations from app_api, app_worker, app_hooks, app_migrator, app_public;
grant select, insert on distribution_allocations to app_api;

select app.attach_audit('distribution_allocations');
