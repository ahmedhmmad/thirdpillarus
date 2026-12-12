-- Families: households, persons, relations, links, contacts, case notes (Phase 2).
-- Enum check lists copy HOUSEHOLD_STATUSES, FAMILY_TYPES, ROLE_IN_HOUSEHOLD, PARENT_STATUS
-- from packages/shared/src/schemas/families.ts.

-- btree_gin lets the trigram GIN index lead with country_id (uuid).
create extension if not exists btree_gin;

create table ref_code_counters (
  country_id uuid primary key references countries (id),
  next int not null default 1
);
revoke all on ref_code_counters from public, app_api, app_worker, app_hooks, app_migrator, app_public;

-- Reference codes are assigned on approval: TP-GZ-00001. Row lock via upsert; never reused.
create function app.next_ref_code(p_country uuid) returns text
language plpgsql security definer
set search_path = pg_catalog
as $$
declare
  v_code text;
  v_n int;
begin
  if not (p_country = any (app.staff_country_ids())) then
    raise exception 'country not in session scope' using errcode = '42501';
  end if;
  select code into v_code from public.countries where id = p_country;
  if v_code is null then
    raise exception 'unknown country %', p_country using errcode = 'P0002';
  end if;
  insert into public.ref_code_counters as c (country_id, next) values (p_country, 2)
  on conflict (country_id) do update set next = c.next + 1
  returning c.next - 1 into v_n;
  return 'TP-' || v_code || '-' || lpad(v_n::text, 5, '0');
end $$;
revoke all on function app.next_ref_code(uuid) from public;
grant execute on function app.next_ref_code(uuid) to app_api;

create table households (
  id uuid primary key default gen_random_uuid(),
  country_id uuid not null references countries (id),
  ref_code text unique,
  status text not null check (status in ('draft', 'pending_review', 'active', 'active_imported', 'waiting_list', 'denied', 'inactive')),
  family_type text check (family_type in ('two_parents', 'single_mother', 'single_father', 'kin', 'nonkin', 'no_children', 'elderly')),
  intake_source text not null check (intake_source in ('staff', 'import')),
  preferred_language text not null check (preferred_language in ('ar', 'en')),
  case_worker_id uuid references users (id),
  address jsonb,
  housing jsonb,
  collected_twice boolean not null default false,
  approved_at timestamptz,
  approved_by uuid references users (id),
  created_by uuid default app.setting_uuid('app.user_id'),
  created_at timestamptz not null default now(),
  -- composite key: child rows reference (id, country_id) so they cannot point into another country
  unique (id, country_id)
);
create index households_status on households (country_id, status, id);

create table persons (
  id uuid primary key default gen_random_uuid(),
  country_id uuid not null references countries (id),
  household_id uuid not null,
  role_in_household text not null check (role_in_household in ('head', 'spouse', 'child', 'other_child', 'parent', 'sibling', 'other_adult')),
  name_ar text,
  name_en text,
  name_search text generated always as (app.normalize_name(coalesce(name_ar, '') || ' ' || coalesce(name_en, ''))) stored,
  dob date,
  gender text check (gender in ('female', 'male')),
  marital_status text,
  id_number_enc bytea,
  id_last4 text,
  id_hmac bytea,
  photo_document_id uuid,
  details jsonb,
  deceased boolean not null default false,
  created_by uuid default app.setting_uuid('app.user_id'),
  created_at timestamptz not null default now(),
  check (name_ar is not null or name_en is not null),
  unique (id, country_id),
  foreign key (household_id, country_id) references households (id, country_id)
);
create index persons_name_search on persons using gin (country_id, name_search public.gin_trgm_ops);
create index persons_id_hmac on persons (country_id, id_hmac);
create index persons_household on persons (country_id, household_id);
-- import name+dob duplicate matching compares each normalized name exactly
create index persons_name_ar_dob on persons (country_id, dob, app.normalize_name(name_ar)) where name_ar is not null;
create index persons_name_en_dob on persons (country_id, dob, app.normalize_name(name_en)) where name_en is not null;

create table person_relations (
  id uuid primary key default gen_random_uuid(),
  country_id uuid not null references countries (id),
  person_id uuid not null,
  related_person_id uuid,
  relation text not null check (relation in ('father', 'mother', 'guardian')),
  status text check (status in ('deceased', 'missing', 'detention', 'separated_here', 'separated_elsewhere', 'unable', 'remarried', 'abandoned', 'unknown', 'other')),
  details jsonb,
  created_by uuid default app.setting_uuid('app.user_id'),
  created_at timestamptz not null default now(),
  foreign key (person_id, country_id) references persons (id, country_id),
  foreign key (related_person_id, country_id) references persons (id, country_id)
);
create index person_relations_person on person_relations (country_id, person_id);
create index person_relations_related on person_relations (country_id, related_person_id) where related_person_id is not null;

create table household_links (
  id uuid primary key default gen_random_uuid(),
  country_id uuid not null references countries (id),
  household_id uuid not null,
  linked_household_id uuid not null,
  reason text not null check (reason in ('split_at_intake', 'married_child', 'parents', 'in_laws', 'relative')),
  created_by uuid default app.setting_uuid('app.user_id'),
  created_at timestamptz not null default now(),
  foreign key (household_id, country_id) references households (id, country_id),
  foreign key (linked_household_id, country_id) references households (id, country_id)
);
create index household_links_household on household_links (country_id, household_id);
create index household_links_linked on household_links (country_id, linked_household_id);

-- Global, notify-owned: one row per phone number, shared across countries.
create table phone_numbers (
  id uuid primary key default gen_random_uuid(),
  e164 text not null unique,
  opt_in boolean not null default false,
  created_by uuid default app.setting_uuid('app.user_id'),
  created_at timestamptz not null default now()
);

create table person_contacts (
  id uuid primary key default gen_random_uuid(),
  country_id uuid not null references countries (id),
  person_id uuid not null,
  phone_number_id uuid references phone_numbers (id),
  email citext,
  contact_role text not null check (contact_role in ('own', 'relative', 'neighbour')),
  consent jsonb,
  created_by uuid default app.setting_uuid('app.user_id'),
  created_at timestamptz not null default now(),
  foreign key (person_id, country_id) references persons (id, country_id)
);
create index person_contacts_phone on person_contacts (country_id, phone_number_id);
create index person_contacts_person on person_contacts (country_id, person_id);

create table case_notes (
  id uuid primary key default gen_random_uuid(),
  country_id uuid not null references countries (id),
  household_id uuid not null,
  person_id uuid,
  program_id uuid references programs (id),
  body text not null,
  created_by uuid default app.setting_uuid('app.user_id'),
  created_at timestamptz not null default now(),
  foreign key (household_id, country_id) references households (id, country_id),
  foreign key (person_id, country_id) references persons (id, country_id)
);
create index case_notes_household on case_notes (country_id, household_id, created_at desc);

-- RLS on every country-scoped table; owner_read for later definer functions.
do $$
declare t text;
begin
  foreach t in array array['households', 'persons', 'person_relations', 'household_links', 'person_contacts', 'case_notes'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format($p$create policy country_scope on %I for all to app_api, app_public
      using (country_id = any (((select app.staff_country_ids())::uuid[])))
      with check (country_id = any (((select app.staff_country_ids())::uuid[])))$p$, t);
    execute format('create policy owner_read on %I for select to app_owner using (true)', t);
    execute format('revoke all on %I from app_worker, app_hooks, app_migrator, app_public', t);
    execute format('grant select, insert, update on %I to app_api', t);
  end loop;
end $$;

revoke all on phone_numbers from app_worker, app_hooks, app_migrator, app_public;
grant select, insert on phone_numbers to app_api;

select app.attach_audit('households');
select app.attach_audit('persons', array['id_number_enc', 'id_hmac']);
select app.attach_audit('person_relations');
select app.attach_audit('household_links');
select app.attach_audit('phone_numbers');
select app.attach_audit('person_contacts');
select app.attach_audit('case_notes');
