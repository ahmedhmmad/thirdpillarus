-- Phase 5a, Task 2: versioned intake form settings per country (admin forms). An admin saves ONE draft, publishes it, and the old published
-- version is archived; "restore" copies an old version into the draft. Overrides are only what the catalog allows (labels, required).
--   * RLS as other country tables: a country's staff (the API checks the form_editor permission). Every write is audited by the row trigger.
--   * The anonymous role app_public still has no table privilege: app.public_form reads one country's published version, or (for a draft
--     saved earlier, which must keep the version it started on) a published or archived version by number. It never returns a draft.
--   * households.form_version and public_drafts.form_version record which version a family answered (null: before this feature).
-- Recovery: forward fix only (add-only; the table starts empty). To undo, drop the function, the table and the two columns in a later migration.

create table form_versions (
  id uuid primary key default gen_random_uuid(),
  country_id uuid not null references countries (id),
  version int not null,
  status text not null check (status in ('draft', 'published', 'archived')),
  overrides jsonb not null default '{}',
  note text,
  created_by uuid not null references users (id),
  created_at timestamptz not null default now(),
  published_at timestamptz,
  updated_at timestamptz not null default now(),
  unique (country_id, version)
);
create unique index form_versions_one_published on form_versions (country_id) where status = 'published';
create unique index form_versions_one_draft on form_versions (country_id) where status = 'draft';

alter table form_versions enable row level security;
alter table form_versions force row level security;
create policy country_scope on form_versions for all to app_api
  using (country_id = any (((select app.staff_country_ids())::uuid[])))
  with check (country_id = any (((select app.staff_country_ids())::uuid[])));
create policy owner_read on form_versions for select to app_owner using (true);
revoke all on form_versions from public, app_hooks, app_migrator, app_public, app_worker;
grant select, insert, update, delete on form_versions to app_api;

select app.attach_audit('form_versions');

alter table households add column form_version int;
alter table public_drafts add column form_version int;

-- The public form: {version, overrides}. No version asked: the published one ({version: null, overrides: {}} when there is none).
-- A version asked: that one if it is published or archived (never a draft); null (unknown country or version) is answered 404 by the API.
create function app.public_form(p_code text, p_version int default null) returns jsonb
language sql stable security definer
set search_path = pg_catalog
as $$
  select case
    when p_version is null then coalesce(
      (select jsonb_build_object('version', f.version, 'overrides', f.overrides) from public.form_versions f where f.country_id = c.id and f.status = 'published'),
      jsonb_build_object('version', null, 'overrides', '{}'::jsonb))
    else (select jsonb_build_object('version', f.version, 'overrides', f.overrides) from public.form_versions f
          where f.country_id = c.id and f.version = p_version and f.status in ('published', 'archived'))
  end
  from public.countries c
  where c.code = upper(p_code)
$$;
revoke all on function app.public_form(text, int) from public;
grant execute on function app.public_form(text, int) to app_public;
