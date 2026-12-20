-- Pending instructions in the ledger, separate from posted double entries.
-- The immutable event fixes the amount, person, currency and effective date.
create table field_held_journals (
  event_id uuid primary key references assistance_events(id),
  country_id uuid not null references countries(id),
  held_at timestamptz not null default now(),
  manager_id uuid references users(id),
  manager_reason text,
  finance_id uuid references users(id),
  finance_reason text,
  journal_id uuid unique references ledger_journals(id),
  state text not null default 'held' check (state in ('held','approved','posted','rejected')),
  check ((manager_id is null) = (state = 'held')),
  check ((finance_id is not null) = (state in ('posted','rejected'))),
  check ((journal_id is not null) = (state = 'posted')),
  check (manager_id <> finance_id)
);
alter table field_held_journals enable row level security;
alter table field_held_journals force row level security;
revoke all on field_held_journals from public, app_api, app_worker, app_hooks, app_public;
grant select, insert on field_held_journals to app_api;
grant update (manager_id, manager_reason, finance_id, finance_reason, state, journal_id) on field_held_journals to app_api;
create policy held_country on field_held_journals for all to app_api using (
  country_id = any (((select app.staff_country_ids())::uuid[]))
) with check (
  country_id = any (((select app.staff_country_ids())::uuid[]))
  and exists (select 1 from assistance_events e where e.id = event_id
    and e.country_id = field_held_journals.country_id and e.funding_source = 'held_trust'
    and e.flag_needs_review and e.source = 'distribution')
);
