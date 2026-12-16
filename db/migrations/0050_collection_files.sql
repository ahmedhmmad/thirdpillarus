-- Collection files (Phase 3c, Task 7): the signature (PNG and stroke data) and thumbprint photo of a handover made on a phone.
--
-- 1. collection_files: one row per file a collection declared when it was recorded (kind, SHA-256, size). The row exists before the
--    file does; `uploaded_at` stays null until app.complete_collection_file (definer) has seen the stored object's SHA-256 and size
--    match the declared ones. app_api cannot update the table at all, so a file can never be marked uploaded any other way.
-- 2. distributions.files_missing: the files that were still missing when a Country Manager closed the distribution anyway, kept for
--    the distribution page ([{ collectionId, kind }]). Cleared on reopen.

create table collection_files (
  collection_id uuid not null,
  country_id uuid not null references countries (id),
  distribution_id uuid not null,
  kind text not null check (kind in ('signature', 'signature_strokes', 'thumbprint')),
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  size integer not null check (size between 1 and 2097152),
  content_type text not null,
  -- collections/<country>/<distribution>/<collection>/<kind>
  s3_key text not null,
  created_at timestamptz not null default now(),
  uploaded_at timestamptz,
  primary key (collection_id, kind),
  check ((kind = 'signature' and content_type = 'image/png')
      or (kind = 'signature_strokes' and content_type = 'application/json')
      or (kind = 'thumbprint' and content_type = 'image/jpeg')),
  foreign key (collection_id, country_id) references collection_events (id, country_id),
  foreign key (distribution_id, country_id) references distributions (id, country_id)
);
create index collection_files_pending on collection_files (distribution_id) where uploaded_at is null;

alter table collection_files enable row level security;
alter table collection_files force row level security;
create policy country_scope on collection_files for all to app_api
  using (country_id = any (((select app.staff_country_ids())::uuid[])))
  with check (country_id = any (((select app.staff_country_ids())::uuid[])));
create policy owner_read on collection_files for select to app_owner using (true);
-- the definer function runs as app_owner, which FORCE RLS also binds
create policy owner_update on collection_files for update to app_owner using (true) with check (true);
revoke all on collection_files from app_api, app_worker, app_hooks, app_migrator, app_public;
grant select, insert on collection_files to app_api;

-- Declared facts never change and an upload is final: only uploaded_at may move, from null to a time, once.
create function app.collection_file_guard() returns trigger
language plpgsql
set search_path = pg_catalog
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'collection files are never deleted' using errcode = '42501';
  end if;
  if (new.collection_id, new.country_id, new.distribution_id, new.kind, new.sha256, new.size, new.content_type, new.s3_key, new.created_at)
     is distinct from (old.collection_id, old.country_id, old.distribution_id, old.kind, old.sha256, old.size, old.content_type, old.s3_key, old.created_at)
     or (old.uploaded_at is not null and new.uploaded_at is distinct from old.uploaded_at) then
    raise exception 'a collection file only changes by being uploaded, once' using errcode = '42501';
  end if;
  return new;
end $$;
create trigger collection_files_guard before update or delete on collection_files
  for each row execute function app.collection_file_guard();
create trigger collection_files_no_truncate before truncate on collection_files
  for each statement execute function app.assistance_refuse();

-- Marks a declared file uploaded once the stored object's SHA-256 and size (read by the caller from the file store) equal what the
-- collection declared. A different hash or size raises BR409 file_mismatch and changes nothing. Sent again after success it changes
-- nothing and answers true again. The collection must be in one of the caller's countries.
create function app.complete_collection_file(p_collection uuid, p_kind text, p_sha256 text, p_size integer)
returns boolean
language plpgsql security definer
set search_path = pg_catalog
as $$
declare
  f public.collection_files;
begin
  select * into f from public.collection_files
   where collection_id = p_collection and kind = p_kind and country_id = any (app.staff_country_ids()) for update;
  if not found then
    raise exception 'file_not_expected: collection % declared no % file', p_collection, p_kind using errcode = 'BR409';
  end if;
  if f.sha256 <> p_sha256 or f.size <> p_size then
    raise exception 'file_mismatch: the stored % does not match what the collection declared', p_kind using errcode = 'BR409';
  end if;
  if f.uploaded_at is null then
    update public.collection_files set uploaded_at = now() where collection_id = p_collection and kind = p_kind;
  end if;
  return true;
end $$;
revoke all on function app.complete_collection_file(uuid, text, text, integer) from public;
grant execute on function app.complete_collection_file(uuid, text, text, integer) to app_api;

select app.attach_audit('collection_files');

alter table distributions add column files_missing jsonb;
