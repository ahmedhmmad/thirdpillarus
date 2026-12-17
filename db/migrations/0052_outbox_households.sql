-- Phase 4b, Task 1 (2/6): the outbox carries household messages (WhatsApp, SMS, family email) beside staff email.
-- Existing staff email rows keep working unchanged: every new column is nullable, the old status values stay, and the
-- household checks apply only to recipient_kind = 'household'. (invitation_id and the household/invitation shape check
-- arrive in 0055, once the invitations table exists.)
-- Recovery: forward fix only; to undo, drop the new columns and restore the old status check in a new migration.

alter table outbox_messages
  add column household_id uuid,
  add column person_id uuid,
  add column contact_kind text check (contact_kind in ('phone', 'email')),
  add column phone_number_id uuid references phone_numbers (id),
  add column email citext,
  add column purpose text check (purpose in
    ('invitation', 'application_received', 'approval_digital_id', 'waiting_list', 'not_approved', 'additional_document', 'distribution_reminder')),
  add column country_id uuid references countries (id),
  add column language text check (language in ('ar', 'en')),
  add column not_before timestamptz,
  add column hold_reason text,
  add column fallback_of uuid references outbox_messages (id),
  add column est_cost_micros bigint check (est_cost_micros is null or est_cost_micros >= 0),
  add column cost_micros bigint check (cost_micros is null or cost_micros >= 0),
  add column reconciled_at timestamptz,
  add column claimed_at timestamptz;

-- a household message points into its own country (the same composite keys the other household tables use)
alter table outbox_messages
  add constraint outbox_household_fk foreign key (household_id, country_id) references households (id, country_id),
  add constraint outbox_person_fk foreign key (person_id, country_id) references persons (id, country_id);

-- the status set grows (superset): 'sending' stays for staff email
alter table outbox_messages drop constraint outbox_messages_status_check;
alter table outbox_messages add constraint outbox_messages_status_check check (status in
  ('queued', 'processing', 'accepted', 'sending', 'sent', 'delivered', 'read', 'failed', 'undelivered', 'suppressed', 'awaiting_investigation'));

-- a household message names its purpose, country, language and contact point, and carries only allowlisted variables
alter table outbox_messages
  add constraint household_has_target check (
    recipient_kind <> 'household' or (
      purpose is not null and country_id is not null and language is not null and contact_kind is not null
      and ((contact_kind = 'phone' and phone_number_id is not null and email is null and channel in ('whatsapp', 'sms'))
        or (contact_kind = 'email' and email is not null and phone_number_id is null and channel = 'email'))
    )
  ),
  add constraint household_vars_allowlist check (
    recipient_kind <> 'household'
    or (jsonb_typeof(vars) = 'object' and (vars - array['firstName', 'refCode', 'link', 'orgShortName']) = '{}'::jsonb)
  );

create index outbox_messages_claim on outbox_messages (not_before, created_at) where status = 'queued' and recipient_kind = 'household';
create index outbox_messages_processing on outbox_messages (claimed_at) where status = 'processing';
create index outbox_messages_household on outbox_messages (country_id, household_id) where household_id is not null;
create index outbox_messages_fallback_of on outbox_messages (fallback_of) where fallback_of is not null;
-- a Twilio SID names exactly one message; callbacks look the row up by it
create unique index outbox_messages_provider_id on outbox_messages (provider_id) where provider_id is not null;

-- staff read household messages of their countries (the existing api_read_own keeps showing rows a user created)
create policy country_read on outbox_messages for select to app_api
  using (country_id = any (((select app.staff_country_ids())::uuid[])));

-- the worker also creates fallback rows and writes the new delivery-state columns
grant insert on outbox_messages to app_worker;
grant update (not_before, hold_reason, est_cost_micros, cost_micros, reconciled_at, claimed_at) on outbox_messages to app_worker;

-- one row per (message SID, status) callback: duplicates and out-of-order callbacks are absorbed by the key
create table outbox_callbacks (
  sid text not null,
  status text not null,
  received_at timestamptz not null default now(),
  primary key (sid, status)
);
alter table outbox_callbacks enable row level security;
alter table outbox_callbacks force row level security;
create policy service_all on outbox_callbacks for all to app_api, app_worker using (true) with check (true);
revoke all on outbox_callbacks from public, app_hooks, app_migrator, app_public;
grant select, insert on outbox_callbacks to app_api, app_worker;
select app.attach_audit('outbox_callbacks');
