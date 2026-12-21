-- Phase 4b, Task 1 (3/6): messaging consent as an append-only event log, the view of what is in force, legacy-migration
-- batches and consent exceptions. phone_numbers.opt_in is no longer read; it stays for compatibility.
-- Every event names one contact point (a phone number or an email) and a scope of purposes x channels. The newest event
-- per (person, contact point, channel, purpose) decides. invitation_id is linked in 0055 (invitations come later).
-- country_id is added to every table here for country-scoped RLS.
-- Recovery: forward fix only. Events are never edited: a mistake is corrected by a new event.

create table consent_migration_batches (
  id uuid primary key default gen_random_uuid(),
  country_id uuid not null references countries (id),
  label text not null,
  cutoff_at timestamptz not null,
  scope jsonb not null default '{}'::jsonb,
  evidence jsonb not null default '{}'::jsonb,
  status text not null default 'dry_run' check (status in ('dry_run', 'applied', 'superseded')),
  dry_run_hash text,
  summary jsonb,
  created_by uuid default app.setting_uuid('app.user_id') references users (id),
  created_at timestamptz not null default now(),
  applied_by uuid references users (id),
  applied_at timestamptz,
  unique (id, country_id),
  check ((status = 'applied') = (applied_at is not null))
);

create table messaging_consents (
  id bigint generated always as identity primary key,
  country_id uuid not null references countries (id),
  person_id uuid,
  phone_number_id uuid references phone_numbers (id),
  email citext,
  status text not null check (status in ('granted', 'withdrawn')),
  purposes text[] not null check (cardinality(purposes) > 0
    and purposes <@ array['invitation', 'application_updates', 'digital_id', 'assistance_notifications', 'distribution_reminders']),
  channels text[] not null check (cardinality(channels) > 0 and channels <@ array['whatsapp', 'sms', 'email']),
  source text not null check (source <> ''),
  wording_version text,
  recorded_by uuid default app.setting_uuid('app.user_id') references users (id),
  recorded_at timestamptz not null default now(),
  consented_on date,
  evidence jsonb,
  batch_id uuid references consent_migration_batches (id),
  invitation_id uuid,
  -- the STOP event this START restored, or the event a withdrawal reverses
  stop_event_id bigint references messaging_consents (id),
  foreign key (person_id, country_id) references persons (id, country_id),
  -- exactly one contact point, and channels that fit it
  check ((phone_number_id is not null) <> (email is not null)),
  check (phone_number_id is null or channels <@ array['whatsapp', 'sms']),
  check (email is null or channels <@ array['email'])
);
create index messaging_consents_person on messaging_consents (country_id, person_id, recorded_at desc);
create index messaging_consents_phone on messaging_consents (phone_number_id, recorded_at desc) where phone_number_id is not null;
create index messaging_consents_email on messaging_consents (email, recorded_at desc) where email is not null;
create index messaging_consents_batch on messaging_consents (batch_id) where batch_id is not null;

-- Append-only, for every role including the owner.
create function app.messaging_consent_append_only() returns trigger
language plpgsql
set search_path = pg_catalog
as $$
begin
  raise exception 'messaging consent events are append-only' using errcode = '23514';
end $$;
create trigger messaging_consents_append_only before update or delete on messaging_consents
  for each row execute function app.messaging_consent_append_only();

-- What is in force: per (person, contact point, channel, purpose) the event with the greatest (recorded_at, id).
-- A later grant for one purpose leaves an earlier grant for another in force, because each tuple stands alone.
-- security_invoker: the caller's RLS applies, not the owner's.
create view current_messaging_consent with (security_invoker = true) as
select distinct on (e.person_id, e.contact_key, e.channel, e.purpose)
  e.person_id, e.contact_key, e.channel, e.purpose, e.status, e.id as event_id
from (
  select c.id, c.person_id, c.status, c.recorded_at,
    coalesce('p:' || c.phone_number_id::text, 'e:' || lower(c.email::text)) as contact_key,
    ch as channel, pu as purpose
  from messaging_consents c, unnest(c.channels) ch, unnest(c.purposes) pu
) e
order by e.person_id, e.contact_key, e.channel, e.purpose, e.recorded_at desc, e.id desc;

create table consent_exceptions (
  id uuid primary key default gen_random_uuid(),
  country_id uuid not null references countries (id),
  kind text not null check (kind in ('shared_across_households', 'relative_number', 'ambiguous', 'start_shared_number', 'invitation_unmatched')),
  status text not null default 'open' check (status in ('open', 'resolved')),
  batch_id uuid references consent_migration_batches (id),
  person_id uuid,
  phone_number_id uuid references phone_numbers (id),
  household_ids uuid[] not null default '{}',
  detail jsonb not null default '{}'::jsonb,
  resolution jsonb,
  created_at timestamptz not null default now(),
  resolved_by uuid references users (id),
  resolved_at timestamptz,
  foreign key (person_id, country_id) references persons (id, country_id),
  check ((status = 'resolved') = (resolution is not null and resolved_at is not null))
);
create index consent_exceptions_open on consent_exceptions (country_id, kind) where status = 'open';

do $$
declare t text;
begin
  foreach t in array array['consent_migration_batches', 'messaging_consents', 'consent_exceptions'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format($p$create policy country_scope on %I for all to app_api
      using (country_id = any (((select app.staff_country_ids())::uuid[])))
      with check (country_id = any (((select app.staff_country_ids())::uuid[])))$p$, t);
    -- SANCTIONED EXCEPTION to country-scoped RLS: the webhook (STOP/START) and send job have no country session.
    execute format('create policy worker_all on %I for all to app_worker using (true) with check (true)', t);
    execute format('revoke all on %I from public, app_hooks, app_migrator, app_public', t);
  end loop;
end $$;
-- events: select and insert only, for app_api and app_worker; no update, no delete
grant select, insert on messaging_consents to app_api, app_worker;
grant usage on sequence messaging_consents_id_seq to app_api, app_worker;
grant select, insert, update on consent_migration_batches to app_api;
grant select on consent_migration_batches to app_worker;
grant select, insert, update on consent_exceptions to app_api, app_worker;
grant select on current_messaging_consent to app_api, app_worker;

select app.attach_audit('consent_migration_batches');
select app.attach_audit('messaging_consents');
select app.attach_audit('consent_exceptions');
