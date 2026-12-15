-- Locations, partners, partner documents and program funders (Phase 3b, Task 2).
-- Check lists copy PARTNER_TYPES and PARTNER_DOC_TYPES in packages/shared/src/schemas/distributions.ts.
--
-- locations         a country's handover places. No delete: deactivating hides one from new distributions (plan call 21).
-- partners          organization-wide rows (country_id stays null, like global rates): readable in any country the user is
--                   scoped to, written only after the API checked the `partners` permission (RLS cannot see permissions).
-- partner_documents agreements and legal documents. The previous/active flip is app.activate_partner_document.
-- program_partners  the mockup's "Funded by" (M:N).
-- The `partner_legal` document type this task needs already exists since 0021 ('MOU' and 'Partner Legal Document', the
-- upload fields partner_mou and partner_legal), so nothing is seeded here.

create table locations (
  id uuid primary key default gen_random_uuid(),
  country_id uuid not null references countries (id),
  name text not null check (length(trim(name)) > 0),
  address text not null check (length(trim(address)) > 0),
  directions text,
  -- the API checks the host list; the database only insists on https
  map_url text not null check (map_url ~ '^https://'),
  active boolean not null default true,
  created_by uuid default app.setting_uuid('app.user_id'),
  created_at timestamptz not null default now(),
  unique (id, country_id)
);
create index locations_country on locations (country_id, active, id);

create table partners (
  id uuid primary key default gen_random_uuid(),
  country_id uuid references countries (id),
  name text not null check (length(trim(name)) > 0),
  type text not null check (type in ('masjid', 'charity', 'foundation', 'company', 'community_group', 'other')),
  registration_id text,
  -- the organization's own country (free text, as on its papers)
  country text,
  address text,
  media_url text,
  contact_name text,
  contact_email text,
  contact_phone text,
  status text not null default 'draft' check (status in ('draft', 'active')),
  created_by uuid default app.setting_uuid('app.user_id'),
  created_at timestamptz not null default now(),
  -- a partner is active only with its organisation and contact details filled in
  check (status = 'draft' or (country is not null and address is not null and contact_name is not null
                              and contact_email is not null and contact_phone is not null))
);
create index partners_name on partners (lower(name), id);

create table partner_documents (
  id uuid primary key default gen_random_uuid(),
  partner_id uuid not null references partners (id),
  doc_type text not null check (doc_type in ('mou', 'charity_status', 'tax_exemption', 'registration_certificate', 'other_legal')),
  document_id uuid not null references documents (id),
  signed_on date,
  state text not null default 'active' check (state in ('active', 'previous')),
  created_by uuid default app.setting_uuid('app.user_id'),
  created_at timestamptz not null default now()
);
create unique index partner_documents_active on partner_documents (partner_id, doc_type) where state = 'active';
create index partner_documents_partner on partner_documents (partner_id, created_at, id);

create table program_partners (
  id uuid primary key default gen_random_uuid(),
  program_id uuid not null references programs (id),
  partner_id uuid not null references partners (id),
  created_by uuid default app.setting_uuid('app.user_id'),
  created_at timestamptz not null default now(),
  unique (program_id, partner_id)
);
create index program_partners_partner on program_partners (partner_id);

-- ---- RLS and grants
alter table locations enable row level security;
alter table locations force row level security;
create policy country_scope on locations for all to app_api
  using (country_id = any (((select app.staff_country_ids())::uuid[])))
  with check (country_id = any (((select app.staff_country_ids())::uuid[])));
create policy owner_read on locations for select to app_owner using (true);

do $$
declare t text;
begin
  foreach t in array array['partners', 'partner_documents', 'program_partners'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    -- organization-wide: any user with a country scope; the API checks `partners` / `programs` / `distributions`
    execute format($p$create policy any_country on %I for all to app_api
      using (cardinality((select app.staff_country_ids())) > 0)
      with check (cardinality((select app.staff_country_ids())) > 0)$p$, t);
    execute format('create policy owner_read on %I for select to app_owner using (true)', t);
  end loop;
end $$;
-- the definer function runs as app_owner, which FORCE RLS also binds
create policy owner_write on partner_documents for all to app_owner using (true) with check (true);

revoke all on locations, partners, partner_documents, program_partners from app_api, app_worker, app_hooks, app_migrator, app_public;
grant select, insert, update on locations, partners to app_api;
grant select, insert on partner_documents to app_api;
-- "replaces the set" (PUT /api/programs/:id/partners)
grant select, insert, delete on program_partners to app_api;

-- ---- the previous/active flip: the new document becomes active, the active one of the same type becomes previous.
-- The session must hold a country; the API has already checked `partners`.
create function app.activate_partner_document(p_partner uuid, p_doc_type text, p_document uuid, p_signed_on date) returns uuid
language plpgsql security definer
set search_path = pg_catalog
as $$
declare
  v_id uuid;
begin
  if cardinality(app.staff_country_ids()) = 0 then
    raise exception 'partner documents are not in your countries' using errcode = '42501';
  end if;
  -- serialize two uploads for one partner (the unique index would refuse the second active row anyway)
  perform pg_advisory_xact_lock(hashtext(p_partner::text));
  perform 1 from public.partners where id = p_partner;
  if not found then
    raise exception 'partner % not found', p_partner using errcode = 'P0002';
  end if;
  update public.partner_documents set state = 'previous'
   where partner_id = p_partner and doc_type = p_doc_type and state = 'active';
  insert into public.partner_documents (partner_id, doc_type, document_id, signed_on, state, created_by)
  values (p_partner, p_doc_type, p_document, p_signed_on, 'active', app.setting_uuid('app.user_id'))
  returning id into v_id;
  return v_id;
end $$;
revoke all on function app.activate_partner_document(uuid, text, uuid, date) from public;
grant execute on function app.activate_partner_document(uuid, text, uuid, date) to app_api;

select app.attach_audit('locations');
select app.attach_audit('partners');
select app.attach_audit('partner_documents');
select app.attach_audit('program_partners');
