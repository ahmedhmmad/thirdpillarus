-- Phase 5b, Task 6: program fit. After intake, staff decide per program: confirm, waitlist or not now (with one of 5 reasons).
-- Suggestions are computed on read from program_rules and never stored; only staff decisions live here (ruling C11).
-- "Send for approval" sets submitted_at on every row of the household; any later change clears it again.
-- The country admin's approval (review decide) reads the submitted confirm / waitlist rows as its program lists.
create table program_fit_decisions (
  household_id uuid not null,
  program_id uuid not null references programs (id),
  country_id uuid not null references countries (id),
  decision text not null check (decision in ('confirm', 'waitlist', 'not_now')),
  reason text check (reason in ('criteria', 'family_declined', 'other_organisation', 'no_funding', 'other')),
  reason_text text check (reason_text is null or (length(trim(reason_text)) > 0 and length(reason_text) <= 500)),
  -- General Cash: { purpose, amount }; empty for other programs
  extra jsonb not null default '{}'::jsonb,
  -- Orphan Sponsorship: the children put forward
  child_person_ids uuid[] not null default '{}',
  added_by_hand boolean not null default false,
  submitted_at timestamptz,
  decided_by uuid default app.setting_uuid('app.user_id'),
  decided_at timestamptz not null default now(),
  primary key (household_id, program_id),
  foreign key (household_id, country_id) references households (id, country_id),
  check ((decision = 'not_now') = (reason is not null)),
  check (reason is distinct from 'other' or reason_text is not null)
);
create index program_fit_country on program_fit_decisions (country_id, household_id);

alter table program_fit_decisions enable row level security;
alter table program_fit_decisions force row level security;
create policy country_scope on program_fit_decisions for all to app_api
  using (country_id = any (((select app.staff_country_ids())::uuid[])))
  with check (country_id = any (((select app.staff_country_ids())::uuid[])));
revoke all on program_fit_decisions from public, app_worker, app_hooks, app_migrator, app_public;
grant select, insert, update, delete on program_fit_decisions to app_api;

select app.attach_audit('program_fit_decisions');
