-- Staff intake drafts and submissions (Phase 2). The payload never holds a plain ID number:
-- the API seals each one into payload._ids (ciphertext, last4, HMAC) before storing the draft.
create table intake_submissions (
  id uuid primary key default gen_random_uuid(),
  country_id uuid not null references countries (id),
  status text not null default 'draft' check (status in ('draft', 'submitted')),
  payload jsonb not null default '{}'::jsonb,
  submitted_at timestamptz,
  household_ids uuid[],
  created_by uuid default app.setting_uuid('app.user_id'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check ((status = 'submitted') = (submitted_at is not null)),
  -- RF4: medical answers move to medical_needs on submit; a submitted payload never keeps them
  check (status = 'draft' or not (payload ? 'medical'))
);
create index intake_submissions_owner on intake_submissions (country_id, created_by, status, id);

alter table intake_submissions enable row level security;
alter table intake_submissions force row level security;
create policy country_scope on intake_submissions for all to app_api, app_public
  using (country_id = any (((select app.staff_country_ids())::uuid[])))
  with check (country_id = any (((select app.staff_country_ids())::uuid[])));
create policy owner_read on intake_submissions for select to app_owner using (true);
revoke all on intake_submissions from app_worker, app_hooks, app_migrator, app_public;
grant select, insert, update on intake_submissions to app_api;

select app.attach_audit('intake_submissions', array['payload']);
