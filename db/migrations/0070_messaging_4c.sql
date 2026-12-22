-- Phase 4c, Task 1: the message types panel. Reminders take a 'days before' timing and a repeat; a distribution's
-- schedule_version goes up whenever its reminders must be planned again, and is part of each reminder's idempotency key.
-- Defaults live in code (no seed rows). Recovery: forward fix only (migrations are add-only); nothing here rewrites data.
alter table messaging_type_settings drop constraint messaging_type_settings_timing_check;
alter table messaging_type_settings add constraint messaging_type_settings_timing_check
  check (timing in ('immediate', 'one_hour', 'next_morning', 'd7', 'd3', 'd2', 'd1'));
alter table messaging_type_settings add column repeat text not null default 'none' check (repeat in ('none', 'day', 'late'));

alter table distributions add column schedule_version int not null default 1;

-- OutboxService.cancelUnsent (call 2): staff actions cancel their own country's household messages that are still queued, never one
-- the worker has claimed. Only these columns, and only queued -> suppressed.
create policy api_cancel_queued on outbox_messages for update to app_api
  using (status = 'queued' and recipient_kind = 'household' and country_id = any (((select app.staff_country_ids())::uuid[])))
  with check (status = 'suppressed');
grant update (status, suppress_reason, hold_reason, updated_at) on outbox_messages to app_api;
