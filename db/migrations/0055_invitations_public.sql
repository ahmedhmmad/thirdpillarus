-- Phase 4b, Task 1 (5/6): invitations, the consent stored on an invitation, public application drafts and rate counters;
-- the two new household intake sources; the non-login "Public application" system user; and the outbox/consent links to
-- invitations (an invitation message has no person yet).
-- The public (anonymous) role has no privilege on any of these tables: public flows go through definer functions added by
-- later tasks, which run as app_owner (hence the owner policies below).
-- Recovery: forward fix only. Nothing existing is rewritten except the households.intake_source check (a superset).

create table invitations (
  id uuid primary key default gen_random_uuid(),
  country_id uuid not null references countries (id),
  name text not null,
  phone_number_id uuid references phone_numbers (id),
  email citext,
  language text not null check (language in ('ar', 'en')),
  -- only the SHA-256 of the token identifies a link; the ciphertext lets staff copy the link while it is valid
  token_hash bytea not null unique check (octet_length(token_hash) = 32),
  token_ciphertext bytea,
  status text not null default 'sent'
    check (status in ('sent', 'delivered', 'failed', 'opened', 'started', 'submitted', 'expired', 'cancelled')),
  expires_at timestamptz not null,
  sent_by uuid default app.setting_uuid('app.user_id') references users (id),
  replaced_by uuid references invitations (id),
  draft_id uuid,
  opened_count integer not null default 0 check (opened_count >= 0),
  last_step integer check (last_step is null or last_step >= 0),
  household_ids uuid[] not null default '{}',
  cancel_reason text,
  created_at timestamptz not null default now(),
  unique (id, country_id),
  check (phone_number_id is not null or email is not null),
  check ((status = 'cancelled') = (cancel_reason is not null))
);
create index invitations_country_status on invitations (country_id, status, created_at desc);
create index invitations_phone on invitations (phone_number_id) where phone_number_id is not null;
create index invitations_email on invitations (email) where email is not null;
create index invitations_sent_by on invitations (sent_by, created_at desc);

create table invitation_consents (
  invitation_id uuid primary key references invitations (id),
  purposes text[] not null check (cardinality(purposes) > 0
    and purposes <@ array['invitation', 'application_updates', 'digital_id', 'assistance_notifications', 'distribution_reminders']),
  channels text[] not null check (cardinality(channels) > 0 and channels <@ array['whatsapp', 'sms', 'email']),
  source text not null check (source in ('invitation_full', 'invitation_only')),
  wording_version text not null,
  recorded_by uuid default app.setting_uuid('app.user_id') references users (id),
  recorded_at timestamptz not null default now()
);

create table public_drafts (
  id uuid primary key default gen_random_uuid(),
  country_id uuid not null references countries (id),
  invitation_id uuid references invitations (id),
  -- sealed ids only: never names, numbers or free text
  payload jsonb not null default '{}'::jsonb check (jsonb_typeof(payload) = 'object'),
  created_at timestamptz not null default now(),
  last_saved_at timestamptz not null default now(),
  submit_key text unique,
  submitted_at timestamptz,
  check ((submit_key is null) or (submitted_at is not null))
);
create index public_drafts_invitation on public_drafts (invitation_id) where invitation_id is not null;
create index public_drafts_stale on public_drafts (last_saved_at) where submitted_at is null;

alter table invitations add constraint invitations_draft_fk foreign key (draft_id) references public_drafts (id);

create table rate_counters (
  key text primary key,
  window_start timestamptz not null,
  count integer not null default 0 check (count >= 0)
);

-- ---- RLS. Staff: their countries. Worker: reads invitations (a cancelled one is never sent) and cleans up.
do $$
declare t text;
begin
  foreach t in array array['invitations', 'invitation_consents', 'public_drafts', 'rate_counters'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    -- definer functions run as app_owner, which FORCE RLS also binds
    execute format('create policy owner_all on %I for all to app_owner using (true) with check (true)', t);
    execute format('revoke all on %I from public, app_api, app_worker, app_hooks, app_migrator, app_public', t);
  end loop;
end $$;

create policy country_scope on invitations for all to app_api
  using (country_id = any (((select app.staff_country_ids())::uuid[])))
  with check (country_id = any (((select app.staff_country_ids())::uuid[])));
create policy country_scope on invitation_consents for all to app_api
  using (exists (select 1 from invitations i where i.id = invitation_id and i.country_id = any (((select app.staff_country_ids())::uuid[]))))
  with check (exists (select 1 from invitations i where i.id = invitation_id and i.country_id = any (((select app.staff_country_ids())::uuid[]))));
create policy country_read on public_drafts for select to app_api
  using (country_id = any (((select app.staff_country_ids())::uuid[])));
-- SANCTIONED EXCEPTION to country-scoped RLS: the worker has no country session.
create policy worker_read on invitations for select to app_worker using (true);
create policy worker_status on invitations for update to app_worker using (true) with check (true);
create policy worker_read on invitation_consents for select to app_worker using (true);
create policy worker_all on public_drafts for all to app_worker using (true) with check (true);
create policy worker_all on rate_counters for all to app_worker using (true) with check (true);

grant select, insert on invitations to app_api;
grant update (status, expires_at, replaced_by, draft_id, opened_count, last_step, household_ids, cancel_reason) on invitations to app_api;
grant select on invitations to app_worker;
grant update (status) on invitations to app_worker;
grant select, insert on invitation_consents to app_api;
grant select on invitation_consents to app_worker;
grant select on public_drafts to app_api;
grant select, delete on public_drafts to app_worker;
grant select, delete on rate_counters to app_worker;

select app.attach_audit('invitations', array['token_hash', 'token_ciphertext']);
select app.attach_audit('invitation_consents');
select app.attach_audit('public_drafts', array['payload']);
-- rate_counters is deliberately not audited: one row change per public request would flood the audit log, and it holds no personal data.

-- ---- links from the outbox and the consent log to invitations
alter table outbox_messages add column invitation_id uuid references invitations (id);
create index outbox_messages_invitation on outbox_messages (invitation_id) where invitation_id is not null;
-- household rows have household and person; invitation rows have an invitation and neither; staff email has none of them
alter table outbox_messages add constraint outbox_target_shape check (
  (recipient_kind = 'staff' and invitation_id is null and household_id is null and person_id is null)
  or (recipient_kind = 'household' and invitation_id is null and household_id is not null and person_id is not null)
  or (recipient_kind = 'household' and invitation_id is not null and household_id is null and person_id is null)
);
alter table messaging_consents add constraint messaging_consents_invitation_fk foreign key (invitation_id) references invitations (id);
create index messaging_consents_invitation on messaging_consents (invitation_id) where invitation_id is not null;

-- ---- household intake sources (a superset)
alter table households drop constraint households_intake_source_check;
alter table households add constraint households_intake_source_check
  check (intake_source in ('staff', 'import', 'invitation', 'public_link'));

-- ---- the non-login "Public application" system user: created_by of records the public form writes.
alter table users add column is_system boolean not null default false;
alter table users add constraint users_system_no_login check (not is_system or cognito_sub is null);
alter table users disable trigger audit_row;
insert into users (id, email, name_en, name_ar, is_system)
values ('00000000-0000-0000-0000-00000000b4b0', 'public-application@system.invalid', 'Public application', 'الطلب العام', true);
alter table users enable trigger audit_row;
