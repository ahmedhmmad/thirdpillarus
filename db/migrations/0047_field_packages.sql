-- Offline packages of the field app (Phase 3c, Task 4). A package is one phone's download of one distribution: a manifest row and its
-- chunks of 50 recipients. Chunks are built once and stored, so a resumed download gets the same bytes. Nothing is updated or deleted
-- except completed_at, which only app.complete_field_package sets (the phone says the download finished).
--
-- The chunk hash is sha256 of the UTF-8 text of the jsonb body (jsonb prints deterministically), made by a trigger so the stored hash
-- always describes the stored body. The API serves that same text, so a phone hashes the bytes it receives and compares.

create table field_packages (
  id uuid primary key default gen_random_uuid(),
  distribution_id uuid not null,
  country_id uuid not null references countries (id),
  device_id uuid not null references devices (id),
  user_id uuid not null references users (id) default app.setting_uuid('app.user_id'),
  generated_at timestamptz not null default now(),
  chunk_count integer not null check (chunk_count >= 0),
  completed_at timestamptz,
  foreign key (distribution_id, country_id) references distributions (id, country_id)
);
create index field_packages_distribution on field_packages (distribution_id) where completed_at is not null;
create index field_packages_user on field_packages (user_id, generated_at);
create index field_packages_device on field_packages (device_id);

create table field_package_chunks (
  package_id uuid not null references field_packages (id),
  index integer not null check (index >= 0),
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  body jsonb not null,
  primary key (package_id, index)
);

create function app.field_package_chunk_hash() returns trigger
language plpgsql
set search_path = pg_catalog
as $$
begin
  new.sha256 := encode(sha256(convert_to(new.body::text, 'UTF8')), 'hex');
  return new;
end $$;
-- sha256 is not null, but NOT NULL is checked after BEFORE triggers: an insert leaves it out and the trigger fills it
create trigger field_package_chunk_hash before insert on field_package_chunks
  for each row execute function app.field_package_chunk_hash();

alter table field_packages enable row level security;
alter table field_packages force row level security;
create policy country_read on field_packages for select to app_api
  using (country_id = any (((select app.staff_country_ids())::uuid[])));
-- a package is made for the signed-in user, in one of their countries
create policy own_insert on field_packages for insert to app_api
  with check (user_id = app.setting_uuid('app.user_id') and country_id = any (((select app.staff_country_ids())::uuid[])));
create policy owner_read on field_packages for select to app_owner using (true);
-- the definer function (owned by app_owner) sets completed_at
create policy owner_complete on field_packages for update to app_owner using (true) with check (true);

alter table field_package_chunks enable row level security;
alter table field_package_chunks force row level security;
-- a chunk holds other families' names and faces: it is readable only through a package of the signed-in user
create policy via_package_read on field_package_chunks for select to app_api
  using (package_id in (select p.id from field_packages p where p.user_id = app.setting_uuid('app.user_id')));
create policy via_package_insert on field_package_chunks for insert to app_api
  with check (package_id in (select p.id from field_packages p where p.user_id = app.setting_uuid('app.user_id')));
create policy owner_read on field_package_chunks for select to app_owner using (true);
-- the purge definer (owned by app_owner) deletes old snapshots
create policy owner_purge on field_package_chunks for delete to app_owner using (true);
create policy owner_purge on field_packages for delete to app_owner using (true);

revoke all on field_packages, field_package_chunks from app_api, app_worker, app_hooks, app_migrator, app_public;
grant select, insert on field_packages, field_package_chunks to app_api;

-- The phone says the download finished. Only the user who made the package, once. Returns false when there is nothing to complete
-- (unknown package, someone else's, or already complete).
create function app.complete_field_package(p_id uuid) returns boolean
language plpgsql security definer
set search_path = pg_catalog
as $$
declare
  me uuid := app.setting_uuid('app.user_id');
begin
  if me is null then
    raise exception 'sign in first' using errcode = '42501';
  end if;
  update public.field_packages set completed_at = now() where id = p_id and user_id = me and completed_at is null;
  return found;
end $$;
revoke all on function app.complete_field_package(uuid) from public;
grant execute on function app.complete_field_package(uuid) to app_api;

-- Has any phone finished downloading this distribution? Asked by whoever issues tokens (any staff of the country), who cannot see
-- the packages of others, so it is a definer answering a yes/no for a distribution in the caller's countries.
create function app.distribution_has_offline_package(p_distribution uuid) returns boolean
language sql stable security definer
set search_path = pg_catalog
as $$
  select exists (select 1 from public.field_packages p
    where p.distribution_id = p_distribution and p.completed_at is not null and p.country_id = any (app.staff_country_ids()))
$$;
revoke all on function app.distribution_has_offline_package(uuid) from public;
grant execute on function app.distribution_has_offline_package(uuid) to app_api;

-- Snapshots are not kept: a chunk holds other families' names and faces, and a phone may use it for 24 hours only (the chunk and complete
-- routes refuse older ones). The chunks go after 24 hours; the manifest row (small, no names) stays 30 days, because the token rule above
-- and a phone's last pull read it, then it goes too. Returns how many chunks and packages were deleted. The worker runs it every hour.
create function app.field_package_purge() returns table (chunks_deleted integer, packages_deleted integer)
language plpgsql security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_chunks integer;
  v_packages integer;
begin
  delete from public.field_package_chunks c
   using public.field_packages p
   where p.id = c.package_id and p.generated_at < now() - interval '24 hours';
  get diagnostics v_chunks = row_count;
  delete from public.field_packages p
   where p.generated_at < now() - interval '30 days';
  get diagnostics v_packages = row_count;
  return query select v_chunks, v_packages;
end $$;
revoke all on function app.field_package_purge() from public;
grant execute on function app.field_package_purge() to app_worker;

-- Only the package rows are audited: a chunk body holds names, and copying it into the audit log would spread them.
select app.attach_audit('field_packages');
