-- Signed distribution sheets, and documents that belong to more than a household person (Phase 3b, Task 8).
-- Ruling: the Phase 2 documents table is relaxed instead of adding a second file store, so partner files and signed sheets
-- reuse the same upload, size/type checks, hashing and audit path. A document now has exactly one owner:
--   a person of a household (household_id and person_id together, as before), a partner, or a distribution.
-- country_id stays NOT NULL and is the row's country scope for every owner kind: for a distribution it must equal the
-- distribution's country (composite FK); a partner is organization-wide, so its documents carry the uploading staff country.

alter table documents
  alter column household_id drop not null,
  alter column person_id drop not null,
  add column partner_id uuid references partners (id),
  add column distribution_id uuid,
  add constraint documents_distribution_country foreign key (distribution_id, country_id) references distributions (id, country_id),
  add constraint documents_id_distribution unique (id, distribution_id),
  add constraint documents_household_person_together check ((household_id is null) = (person_id is null)),
  add constraint documents_one_owner check ((household_id is not null)::int + (partner_id is not null)::int + (distribution_id is not null)::int = 1);
create index documents_partner on documents (partner_id, created_at, id) where partner_id is not null;
create index documents_distribution on documents (distribution_id, created_at, id) where distribution_id is not null;

-- area 'distribution' (a signed sheet is neither medical nor general). The RLS policy of 0030 already reads
-- `area <> 'medical' or app.can_medical(...)` plus the country of the row, which is right for every owner kind.
alter table document_types drop constraint document_types_area_check;
alter table document_types add constraint document_types_area_check check (area in ('general', 'medical', 'assistance', 'distribution'));
alter table documents drop constraint documents_area_check;
alter table documents add constraint documents_area_check check (area in ('general', 'medical', 'assistance', 'distribution'));
alter table document_types disable trigger audit_row;
insert into document_types (name_en, name_ar, area) values ('Signed Sheet', 'كشف موقّع', 'distribution');
alter table document_types enable trigger audit_row;

-- ---- signed sheets: several per distribution; Remove sets removed_at and keeps the file.
create table signed_sheets (
  id uuid primary key default gen_random_uuid(),
  country_id uuid not null references countries (id),
  distribution_id uuid not null,
  document_id uuid not null unique,
  attached_by uuid not null default app.setting_uuid('app.user_id') references users (id),
  attached_at timestamptz not null default now(),
  removed_at timestamptz,
  removed_by uuid references users (id),
  check ((removed_at is null) = (removed_by is null)),
  foreign key (distribution_id, country_id) references distributions (id, country_id),
  -- the file must be one of this distribution's own documents
  foreign key (document_id, distribution_id) references documents (id, distribution_id)
);
create index signed_sheets_distribution on signed_sheets (distribution_id, attached_at, id);

alter table signed_sheets enable row level security;
alter table signed_sheets force row level security;
create policy country_scope on signed_sheets for all to app_api
  using (country_id = any (((select app.staff_country_ids())::uuid[])))
  with check (country_id = any (((select app.staff_country_ids())::uuid[])));
create policy owner_read on signed_sheets for select to app_owner using (true);

revoke all on signed_sheets from app_api, app_worker, app_hooks, app_migrator, app_public;
grant select, insert on signed_sheets to app_api;
grant update (removed_at, removed_by) on signed_sheets to app_api;

-- a removal is final: it can be set once, never cleared or moved
create function app.signed_sheet_guard() returns trigger
language plpgsql
set search_path = pg_catalog
as $$
begin
  if old.removed_at is not null then
    raise exception 'a removed signed sheet cannot change' using errcode = '23514';
  end if;
  return new;
end $$;
create trigger signed_sheets_guard before update on signed_sheets
  for each row execute function app.signed_sheet_guard();

select app.attach_audit('signed_sheets');
