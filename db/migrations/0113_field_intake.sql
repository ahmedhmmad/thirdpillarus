-- Family registration in the phone app (docs/plans/2026-12-25-bms-field-intake.md, section 3.4).
--
-- 1. field_intake_kits: which phone got the registration form of which country, for whom. It proves that a registration belongs to a
--    country the person could register in, after they lost the country or it was locked. Written by app.issue_intake_kit only.
-- 2. intake_submissions: the phone, the moment the last consent was given, and what the reviewer has to know. All empty for the web and
--    the public form.
-- 3. intake_files: the photos and signatures a registration declared when it was received. As collection_files (0050): the row exists
--    before the file does, and only app.complete_intake_file sets uploaded_at, once the stored object matches the declared facts.
-- The check lists copy INTAKE_FLAGS, INTAKE_FILE_KINDS and INTAKE_FILE_CONTENT_TYPES in packages/shared/src/schemas/field-intake.ts.
-- Recovery: forward fix only (add-only; nothing existing changes).

create table field_intake_kits (
  id uuid primary key default gen_random_uuid(),
  country_id uuid not null references countries (id),
  device_id uuid not null references devices (id),
  user_id uuid not null references users (id) default app.setting_uuid('app.user_id'),
  first_issued_at timestamptz not null default now(),
  issued_at timestamptz not null default now(),
  unique (device_id, user_id, country_id)
);

alter table field_intake_kits enable row level security;
alter table field_intake_kits force row level security;
create policy country_scope on field_intake_kits for all to app_api
  using (country_id = any (((select app.staff_country_ids())::uuid[])))
  with check (country_id = any (((select app.staff_country_ids())::uuid[])));
-- the definer functions run as app_owner, which FORCE RLS also binds
create policy owner_read on field_intake_kits for select to app_owner using (true);
create policy owner_insert on field_intake_kits for insert to app_owner with check (true);
create policy owner_update on field_intake_kits for update to app_owner using (true) with check (true);
revoke all on field_intake_kits from public, app_api, app_worker, app_hooks, app_migrator, app_public;
grant select on field_intake_kits to app_api;

alter table intake_submissions
  add column device_id uuid references devices (id),
  add column signed_at timestamptz,
  add column flags text[] not null default '{}'
    check (flags <@ array['device_revoked', 'staff_deactivated', 'country_locked', 'clock_gap', 'medical_not_saved']);
create policy owner_read on intake_submissions for select to app_owner using (true);

create table intake_files (
  -- made on the phone
  id uuid primary key,
  country_id uuid not null references countries (id),
  submission_id uuid not null references intake_submissions (id),
  -- whose document it is, or who signed
  person_id uuid not null,
  kind text not null check (kind in ('consent_signature', 'consent_strokes', 'consent_thumbprint', 'document')),
  document_type_id uuid references document_types (id),
  -- the wakalah rows this evidence signed: the signer's own and those of the minors they signed for
  wakalah_ids uuid[] not null default '{}',
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  size integer not null check (size between 1 and 2097152),
  content_type text not null,
  -- docs/<country>/<person>/<id> for a document, intake/<country>/<submission>/<id> for consent evidence
  s3_key text not null unique,
  created_at timestamptz not null default now(),
  uploaded_at timestamptz,
  check ((kind = 'document') = (document_type_id is not null)),
  check ((kind = 'consent_signature' and content_type = 'image/png')
      or (kind = 'consent_strokes' and content_type = 'application/json')
      or (kind in ('consent_thumbprint', 'document') and content_type = 'image/jpeg')),
  foreign key (person_id, country_id) references persons (id, country_id)
);
create index intake_files_submission on intake_files (submission_id);
create index intake_files_person on intake_files (person_id);

alter table intake_files enable row level security;
alter table intake_files force row level security;
create policy country_scope on intake_files for all to app_api
  using (country_id = any (((select app.staff_country_ids())::uuid[])))
  with check (country_id = any (((select app.staff_country_ids())::uuid[])));
create policy owner_read on intake_files for select to app_owner using (true);
create policy owner_update on intake_files for update to app_owner using (true) with check (true);
revoke all on intake_files from public, app_api, app_worker, app_hooks, app_migrator, app_public;
grant select, insert on intake_files to app_api;

-- Declared facts never change and an upload is final: a file starts as not uploaded, and only uploaded_at may move, once.
create function app.intake_file_guard() returns trigger
language plpgsql
set search_path = pg_catalog, pg_temp
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'registration files are never deleted' using errcode = '42501';
  end if;
  if tg_op = 'INSERT' then
    if new.uploaded_at is not null then
      raise exception 'a registration file starts as not uploaded' using errcode = '42501';
    end if;
    return new;
  end if;
  if (to_jsonb(new) - 'uploaded_at') is distinct from (to_jsonb(old) - 'uploaded_at')
     or (old.uploaded_at is not null and new.uploaded_at is distinct from old.uploaded_at) then
    raise exception 'a registration file only changes by being uploaded, once' using errcode = '42501';
  end if;
  return new;
end $$;
create trigger intake_files_guard before insert or update or delete on intake_files
  for each row execute function app.intake_file_guard();
create trigger intake_files_no_truncate before truncate on intake_files
  for each statement execute function app.assistance_refuse();

-- Notes that the caller's phone gets the form of a country now, and answers that moment. A locked country records nothing and answers null.
create function app.issue_intake_kit(p_country uuid, p_device uuid) returns timestamptz
language plpgsql security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  me uuid := app.setting_uuid('app.user_id');
  v_issued timestamptz;
begin
  if exists (select 1 from public.countries c where c.id = p_country and c.locked_at is not null) then
    return null;
  end if;
  if me is null or not p_country = any (app.staff_country_ids())
     or not exists (select 1 from public.devices d where d.id = p_device and d.user_id = me) then
    raise exception 'a registration form is given to a phone of the signed-in person, for one of their countries' using errcode = '42501';
  end if;
  insert into public.field_intake_kits as k (country_id, device_id, user_id) values (p_country, p_device, me)
  on conflict (device_id, user_id, country_id) do update set issued_at = greatest(k.issued_at, excluded.issued_at)
  returning k.issued_at into v_issued;
  return v_issued;
end $$;

-- When this phone first and last got the form of a country, for the caller. No row: never.
create function app.field_intake_country(p_country uuid, p_device uuid) returns table (first_issued_at timestamptz, issued_at timestamptz)
language sql stable security definer
set search_path = pg_catalog, pg_temp
as $$
  select k.first_issued_at, k.issued_at from public.field_intake_kits k
  where k.country_id = p_country and k.device_id = p_device and k.user_id = app.setting_uuid('app.user_id')
$$;

-- The country of a file of a registration the caller sent from this phone (else null), also after they lost the country or it was locked.
create function app.field_intake_file_country(p_file uuid, p_device uuid) returns uuid
language sql stable security definer
set search_path = pg_catalog, pg_temp
as $$
  select f.country_id from public.intake_files f join public.intake_submissions s on s.id = f.submission_id
  where f.id = p_file and s.created_by = app.setting_uuid('app.user_id') and s.device_id = p_device
$$;

-- As app.complete_collection_file (0050): marks a declared file uploaded once the stored object's SHA-256 and size (read by the caller
-- from the file store) equal the declared ones. Sent again after success it changes nothing and answers true again. Only for a
-- registration the caller sent, in one of the request's countries.
create function app.complete_intake_file(p_file uuid, p_sha256 text, p_size integer) returns boolean
language plpgsql security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  f public.intake_files;
begin
  select x.* into f from public.intake_files x
   where x.id = p_file and x.country_id = any (app.staff_country_ids())
     and exists (select 1 from public.intake_submissions s where s.id = x.submission_id and s.created_by = app.setting_uuid('app.user_id'))
   for update;
  if not found then
    raise exception 'file_not_expected: no registration of this person declared the file %', p_file using errcode = 'BR409';
  end if;
  if (f.sha256, f.size) is distinct from (p_sha256, p_size) then
    raise exception 'file_mismatch: the stored file does not match what the registration declared' using errcode = 'BR409';
  end if;
  if f.uploaded_at is null then
    update public.intake_files set uploaded_at = now() where id = p_file;
  end if;
  return true;
end $$;

revoke all on function app.issue_intake_kit(uuid, uuid), app.field_intake_country(uuid, uuid), app.field_intake_file_country(uuid, uuid),
  app.complete_intake_file(uuid, text, integer) from public;
grant execute on function app.issue_intake_kit(uuid, uuid), app.field_intake_country(uuid, uuid), app.field_intake_file_country(uuid, uuid),
  app.complete_intake_file(uuid, text, integer) to app_api;

select app.attach_audit('field_intake_kits');
-- the kind of document and the file's address say something about a person; which file changed is enough for the log
select app.attach_audit('intake_files', array['sha256', 's3_key', 'document_type_id']);
