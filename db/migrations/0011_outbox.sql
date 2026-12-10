-- Task 11: transactional outbox for staff email (and, later, household WhatsApp/SMS).
-- (The brief named this 0009; 0009 and 0010 were taken, so it is 0011.)
create table outbox_messages (
  id uuid primary key default gen_random_uuid(),
  idempotency_key text not null unique,
  channel text not null check (channel in ('email', 'whatsapp', 'sms')),
  recipient_kind text not null check (recipient_kind in ('staff', 'household')),
  recipient_user_id uuid references users (id),
  template text not null,
  vars jsonb not null default '{}'::jsonb,
  status text not null default 'queued'
    check (status in ('queued', 'sending', 'sent', 'delivered', 'read', 'failed')),
  provider_id text,
  cost_minor integer,
  attempts integer not null default 0,
  last_error text,
  created_by uuid default app.setting_uuid('app.user_id'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  sent_at timestamptz,
  -- Staff email may only carry these variables: never beneficiary names or zakat status.
  constraint staff_vars_allowlist check (
    recipient_kind <> 'staff' or (jsonb_typeof(vars) = 'object' and (vars - array['recipientName', 'link', 'count']) = '{}'::jsonb)
  ),
  constraint staff_has_recipient check (recipient_kind <> 'staff' or recipient_user_id is not null)
);
create index outbox_messages_status on outbox_messages (status) where status in ('queued', 'sending');

alter table outbox_messages enable row level security;
alter table outbox_messages force row level security;

-- app_api may only INSERT, and read back the rows it created itself.
create policy api_insert on outbox_messages for insert to app_api with check (true);
create policy api_read_own on outbox_messages for select to app_api
  using (created_by = app.setting_uuid('app.user_id'));
grant select, insert on outbox_messages to app_api;

-- SANCTIONED EXCEPTION to country-scoped RLS: staff email is not per-country and the worker
-- has no country session, so app_worker may read and update every outbox row. It cannot insert
-- or delete, and may only change the delivery-state columns.
create policy worker_all on outbox_messages for all to app_worker using (true) with check (true);
grant select on outbox_messages to app_worker;
grant update (status, provider_id, cost_minor, attempts, last_error, updated_at, sent_at) on outbox_messages to app_worker;

select app.attach_audit('outbox_messages');

-- Finance recipients for rate alerts. user_country_roles is country-scoped by RLS, so this
-- definer function returns just ids of active Finance users in the country (or in any
-- country when none is given).
create function app.finance_user_ids(p_country uuid default null) returns setof uuid
language sql stable security definer
set search_path = pg_catalog
as $$
  select distinct r.user_id from public.user_country_roles r
  join public.users u on u.id = r.user_id and u.deactivated_at is null
  where r.role = 'finance' and (p_country is null or r.country_id = p_country)
$$;
revoke all on function app.finance_user_ids(uuid) from public;
grant execute on function app.finance_user_ids(uuid) to app_api;
