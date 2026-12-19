-- Phase 4b, Task 1 (1/6): messaging setup. One config row (never holds a secret: only SSM version numbers and masks),
-- its activation history, the synced Twilio senders and templates, per-country mappings, per-type settings, budgets
-- and prices. Money is in micro-dollars (bigint, 1 = $0.000001).
-- Recovery: forward fix only (migrations are add-only). Nothing here rewrites existing data except the one
-- countries.settings key for Egypt below.

-- ---- global tables (not per country). The API checks the `messaging_settings` permission (System Admin only);
-- the worker reads them to send and writes sync results. Neither role has delete.
create table messaging_config (
  id smallint primary key default 1 check (id = 1),
  account_sid text,
  api_key_sid text,
  turnstile_site_key text,
  api_key_secret_version int,
  auth_token_version int,
  turnstile_secret_version int,
  api_key_secret_mask text,
  auth_token_mask text,
  turnstile_secret_mask text,
  config_version bigint not null default 0,
  global_paused boolean not null default true,
  global_budget_micros bigint check (global_budget_micros is null or global_budget_micros >= 0),
  last_validated_at timestamptz,
  last_synced_at timestamptz,
  last_error text,
  updated_at timestamptz not null default now()
);
-- Seed: the row exists from the start, with sending paused. Seed rows are not business events: keep them out of audit.
insert into messaging_config (id, global_paused) values (1, true);

create table messaging_config_history (
  id bigint generated always as identity primary key,
  config_version bigint not null,
  api_key_secret_version int,
  auth_token_version int,
  turnstile_secret_version int,
  api_key_secret_mask text,
  auth_token_mask text,
  turnstile_secret_mask text,
  activated_by uuid default app.setting_uuid('app.user_id') references users (id),
  activated_at timestamptz not null default now()
);

create table twilio_senders (
  sid text primary key,
  kind text not null check (kind in ('whatsapp', 'sms_number', 'sms_alpha', 'messaging_service')),
  address text,
  state text not null default 'available',
  last_seen_at timestamptz not null default now()
);

create table twilio_templates (
  content_sid text primary key,
  name text not null,
  language text not null,
  variables text[] not null default '{}',
  body text,
  whatsapp_state text not null default 'missing'
    check (whatsapp_state in ('approved', 'pending', 'rejected', 'paused', 'disabled', 'missing')),
  last_seen_at timestamptz not null default now()
);

do $$
declare t text;
begin
  foreach t in array array['messaging_config', 'messaging_config_history', 'twilio_senders', 'twilio_templates'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format('create policy staff_all on %I for all to app_api, app_worker using (true) with check (true)', t);
    execute format('revoke all on %I from public, app_hooks, app_migrator, app_public', t);
  end loop;
end $$;
grant select, update on messaging_config to app_api;
grant select, update (last_validated_at, last_synced_at, last_error) on messaging_config to app_worker;
grant select, insert on messaging_config_history to app_api;
grant select on messaging_config_history to app_worker;
grant select, insert, update on twilio_senders, twilio_templates to app_api, app_worker;

-- ---- per country
create table messaging_country_senders (
  country_id uuid primary key references countries (id),
  whatsapp_sender_sid text references twilio_senders (sid),
  sms_sender_sid text references twilio_senders (sid)
);

create table messaging_mappings (
  country_id uuid not null references countries (id),
  purpose text not null check (purpose in
    ('invitation', 'application_received', 'approval_digital_id', 'waiting_list', 'not_approved', 'additional_document', 'distribution_reminder')),
  language text not null check (language in ('ar', 'en')),
  content_sid text not null references twilio_templates (content_sid),
  primary key (country_id, purpose, language)
);

create table messaging_type_settings (
  country_id uuid not null references countries (id),
  purpose text not null check (purpose in
    ('invitation', 'application_received', 'approval_digital_id', 'waiting_list', 'not_approved', 'additional_document', 'distribution_reminder')),
  enabled boolean not null default true,
  timing text not null default 'immediate' check (timing in ('immediate', 'one_hour', 'next_morning')),
  primary key (country_id, purpose)
);

-- country_id null = the global limit
create table messaging_budget_months (
  id uuid primary key default gen_random_uuid(),
  country_id uuid references countries (id),
  month date not null check (month = date_trunc('month', month)::date),
  limit_micros bigint check (limit_micros is null or limit_micros >= 0),
  reserved_micros bigint not null default 0 check (reserved_micros >= 0),
  spent_micros bigint not null default 0 check (spent_micros >= 0)
);
create unique index messaging_budget_months_key on messaging_budget_months (country_id, month) nulls not distinct;

create table messaging_prices (
  country_id uuid not null references countries (id),
  channel text not null check (channel in ('whatsapp', 'sms', 'email')),
  est_micros bigint not null check (est_micros >= 0),
  primary key (country_id, channel)
);

do $$
declare t text;
begin
  foreach t in array array['messaging_country_senders', 'messaging_mappings', 'messaging_type_settings', 'messaging_prices'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format($p$create policy country_scope on %I for all to app_api
      using (country_id = any (((select app.staff_country_ids())::uuid[])))
      with check (country_id = any (((select app.staff_country_ids())::uuid[])))$p$, t);
    -- SANCTIONED EXCEPTION to country-scoped RLS: the worker has no country session (as for outbox_messages).
    execute format('create policy worker_read on %I for select to app_worker using (true)', t);
    execute format('revoke all on %I from public, app_hooks, app_migrator, app_public', t);
    execute format('grant select, insert, update, delete on %I to app_api', t);
    execute format('grant select on %I to app_worker', t);
  end loop;
end $$;

alter table messaging_budget_months enable row level security;
alter table messaging_budget_months force row level security;
create policy country_scope on messaging_budget_months for all to app_api
  using (country_id is null or country_id = any (((select app.staff_country_ids())::uuid[])))
  with check (country_id is null or country_id = any (((select app.staff_country_ids())::uuid[])));
create policy worker_all on messaging_budget_months for all to app_worker using (true) with check (true);
revoke all on messaging_budget_months from public, app_hooks, app_migrator, app_public;
grant select, insert, update on messaging_budget_months to app_api;
grant select, insert on messaging_budget_months to app_worker;
grant update (reserved_micros, spent_micros) on messaging_budget_months to app_worker;

select app.attach_audit('messaging_config');
select app.attach_audit('messaging_config_history');
select app.attach_audit('twilio_senders');
select app.attach_audit('twilio_templates');
select app.attach_audit('messaging_country_senders');
select app.attach_audit('messaging_mappings');
select app.attach_audit('messaging_type_settings');
select app.attach_audit('messaging_budget_months');
select app.attach_audit('messaging_prices');

-- Egypt may send family email; every other key takes its default in code until a country edits it.
alter table countries disable trigger audit_row;
update countries set settings = settings || '{"familyEmailAllowed": true}'::jsonb where code = 'EG';
alter table countries enable trigger audit_row;
