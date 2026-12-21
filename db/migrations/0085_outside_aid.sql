-- Phase 5b, Task 5: outside aid. What a household already receives from other organisations, kept on its profile.
-- Amount and currency are both given or both left out. Rows are household-scoped and country-scoped like case_notes;
-- read and written through the API only (`records` to read, `records_edit` to write, checked there).
create table outside_aid_entries (
  id uuid primary key default gen_random_uuid(),
  country_id uuid not null references countries (id),
  household_id uuid not null,
  organisation text not null check (length(trim(organisation)) > 0 and length(organisation) <= 200),
  aid_type text not null check (length(trim(aid_type)) > 0 and length(aid_type) <= 100),
  amount numeric(18, 2) check (amount >= 0),
  currency char(3) references currencies (code),
  from_date date not null,
  to_date date,
  note text check (note is null or length(note) <= 2000),
  created_by uuid default app.setting_uuid('app.user_id'),
  created_at timestamptz not null default now(),
  check ((amount is null) = (currency is null)),
  constraint outside_aid_dates check (to_date is null or to_date >= from_date),
  foreign key (household_id, country_id) references households (id, country_id)
);
create index outside_aid_household on outside_aid_entries (country_id, household_id, from_date desc, id);

alter table outside_aid_entries enable row level security;
alter table outside_aid_entries force row level security;
create policy country_scope on outside_aid_entries for all to app_api
  using (country_id = any (((select app.staff_country_ids())::uuid[])))
  with check (country_id = any (((select app.staff_country_ids())::uuid[])));
revoke all on outside_aid_entries from public, app_worker, app_hooks, app_migrator, app_public;
grant select, insert, update, delete on outside_aid_entries to app_api;

select app.attach_audit('outside_aid_entries');
