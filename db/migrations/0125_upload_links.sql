-- The private page where a family sends the documents that are missing (docs/plans/2026-12-31-family-emails.md, part 2). A link works for 14 days.
--   * upload_links is its own table, not a kind of digital_ids: a code that opens the upload page can never be read as a family's card.
--   * only the SHA-256 of a code is kept, and a sealed copy so that the worker can write the link into the email (as invitations and digital IDs).
--   * the page is told the type of each open GENERAL document and the first name of the person it is for. Never a medical document, a file, or
--     anything else of the family.
--   * a family whose data was deleted: nothing here names it, its documents are gone, and the page answers "not valid".
-- Recovery: forward fix only. To undo, drop the function, the policy and the table, and restore the outbox check (0076) and app.outbox_link (0065).

create table upload_links (
  id uuid primary key,
  country_id uuid not null references countries (id),
  household_id uuid not null,
  token_hash bytea not null unique check (octet_length(token_hash) = 32),
  token_ciphertext bytea not null,
  issued_by uuid not null default app.setting_uuid('app.user_id') references users (id),
  issued_at timestamptz not null default now(),
  expires_at timestamptz not null,
  foreign key (household_id, country_id) references households (id, country_id),
  check (expires_at > issued_at)
);
create index upload_links_household on upload_links (household_id);
alter table upload_links enable row level security;
alter table upload_links force row level security;
create policy country_scope on upload_links for all to app_api
  using (country_id = any (((select app.staff_country_ids())::uuid[])))
  with check (country_id = any (((select app.staff_country_ids())::uuid[])));
create policy owner_read on upload_links for select to app_owner using (true);
revoke all on upload_links from app_api, app_worker, app_hooks, app_migrator, app_public;
grant select, insert on upload_links to app_api; -- never changed: it runs out by itself
create trigger refuse_erased before insert on upload_links for each row execute function app.refuse_erased('h:household_id');
select app.attach_audit('upload_links', array['token_hash', 'token_ciphertext']);

-- a file whose sending broke off stays on the page, so that it can be sent again
create policy owner_read_pending on documents for select to app_owner using (area = 'general' and status = 'pending_upload');

alter table outbox_messages drop constraint household_vars_allowlist;
alter table outbox_messages add constraint household_vars_allowlist check (
  recipient_kind <> 'household'
  or (jsonb_typeof(vars) = 'object'
      and (vars - array['firstName', 'refCode', 'linkRef', 'orgShortName']
                - (case when purpose = 'distribution_reminder' then array['distributionId', 'recipientId', 'scheduleVersion', 'reminderDate', 'distributionDate', 'locationId'] else array[]::text[] end)) = '{}'::jsonb
      and (not (vars ? 'linkRef') or vars ->> 'linkRef' ~ '^(digital|invitation|upload):[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'))
);

-- As 0065, with the upload link: live until it runs out, and only while a document is still missing.
create or replace function app.outbox_link(p_outbox uuid) returns table (kind text, token_id uuid, ciphertext bytea, live boolean)
language sql stable security definer
set search_path = pg_catalog
as $$
  with ref as (
    select split_part(o.vars ->> 'linkRef', ':', 1) as kind, split_part(o.vars ->> 'linkRef', ':', 2)::uuid as id
    from public.outbox_messages o where o.id = p_outbox and o.vars ? 'linkRef'
  )
  select r.kind, i.id, i.token_ciphertext,
         (i.status in ('queued', 'sent', 'delivered', 'failed', 'opened', 'started') and i.expires_at > now())
  from ref r join public.invitations i on r.kind = 'invitation' and i.id = r.id
  union all
  select r.kind, d.id, d.token_ciphertext, (d.revoked_at is null)
  from ref r join public.digital_ids d on r.kind = 'digital' and d.id = r.id and d.kind = 'digital'
  union all
  select r.kind, u.id, u.token_ciphertext, (u.expires_at > now() and exists (
    select 1 from public.documents d where d.household_id = u.household_id and d.country_id = u.country_id and d.area = 'general' and d.status in ('missing', 'requested')))
  from ref r join public.upload_links u on r.kind = 'upload' and u.id = r.id
$$;

-- What the upload page shows. The ids are for the server only: it does not pass the household on.
create function app.public_upload_link(p_hash bytea) returns jsonb
language sql stable security definer
set search_path = pg_catalog
as $$
  select case
    when u.id is null or h.erased_at is not null then jsonb_build_object('state', 'unknown')
    when u.expires_at <= now() then jsonb_build_object('state', 'expired', 'language', h.preferred_language, 'helpline', nullif(btrim(c.settings ->> 'helpline'), ''))
    when c.locked_at is not null then jsonb_build_object('state', 'paused', 'language', h.preferred_language, 'helpline', nullif(btrim(c.settings ->> 'helpline'), ''))
    else jsonb_build_object('state', 'ok', 'countryId', u.country_id, 'householdId', u.household_id, 'language', h.preferred_language,
      'helpline', nullif(btrim(c.settings ->> 'helpline'), ''),
      'documents', coalesce((
        select jsonb_agg(jsonb_build_object('id', d.id, 'personId', d.person_id, 'documentTypeId', d.document_type_id,
            'name', jsonb_build_object('ar', t.name_ar, 'en', t.name_en),
            'person', jsonb_build_object('ar', split_part(btrim(coalesce(p.name_ar, p.name_en, '')), ' ', 1), 'en', split_part(btrim(coalesce(p.name_en, p.name_ar, '')), ' ', 1)))
          order by d.created_at, d.id)
        from public.documents d join public.document_types t on t.id = d.document_type_id join public.persons p on p.id = d.person_id
        where d.household_id = u.household_id and d.country_id = u.country_id and d.area = 'general' and t.active and d.status in ('missing', 'requested', 'pending_upload')), '[]'::jsonb))
    end
  from (select 1) one
  left join public.upload_links u on u.token_hash = p_hash
  left join public.households h on h.id = u.household_id
  left join public.countries c on c.id = u.country_id
$$;
revoke all on function app.public_upload_link(bytea) from public;
grant execute on function app.public_upload_link(bytea) to app_public;
