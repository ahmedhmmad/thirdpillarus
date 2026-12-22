-- Needs review: the calls staff make for a family on a "Call needed" item (plan 2026-12-22, Task 7, decision 9).
--   * A call that reached the family closes its item; one that did not keeps it open and is listed as an attempt.
--   * note is private text: its value stays out of the audit trail (audit_row masks it), as review_items.note.
--   * Rows are add-only: the API may insert and read them, nothing else. The worker has no access.
-- Recovery: forward fix only (add-only). To undo: drop table call_logs.

create table call_logs (
  id uuid primary key default gen_random_uuid(),
  country_id uuid not null references countries (id),
  household_id uuid not null,
  review_item_id uuid not null,
  reached boolean not null,
  note text check (note is null or (length(trim(note)) > 0 and length(note) <= 500)),
  created_by uuid default app.setting_uuid('app.user_id'),
  created_at timestamptz not null default now(),
  foreign key (household_id, country_id) references households (id, country_id),
  foreign key (review_item_id, country_id) references review_items (id, country_id)
);
create index call_logs_item on call_logs (review_item_id, created_at);
create index call_logs_household on call_logs (household_id);

alter table call_logs enable row level security;
alter table call_logs force row level security;
create policy country_scope on call_logs for all to app_api
  using (country_id = any (((select app.staff_country_ids())::uuid[])))
  with check (country_id = any (((select app.staff_country_ids())::uuid[])));
create policy owner_all on call_logs for all to app_owner using (true) with check (true);

revoke all on call_logs from public, app_worker, app_hooks, app_migrator, app_public;
grant select, insert on call_logs to app_api;

select app.attach_audit('call_logs', array['note']);
