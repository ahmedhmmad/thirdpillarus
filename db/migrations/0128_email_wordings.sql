-- The words of the family emails can be changed (owner, 2027-01-02): one draft per email, approved by a System Admin, kept as versions.
--   * Version 1 is the approved document of 2026-12-30. It stays in the code (packages/shared/src/messaging/family-email-texts.ts) and has
--     no row here, so an email nobody changed needs nothing from this table.
--   * One text for every country; no beneficiary data, so no country_id. The newest in_use_from of a purpose is the text in use.
--   * The fields and their {details} are checked by the API with the same rules as the page; here only the shape.
-- Recovery: forward fix only (add-only; nothing existing changes). Without this table every email has its original words.
create table email_wordings (
  id uuid primary key default gen_random_uuid(),
  purpose text not null check (purpose in
    ('invitation', 'application_received', 'approval_digital_id', 'waiting_list', 'not_approved', 'additional_document', 'distribution_reminder')),
  -- given at approval (2, 3, ...); null on the draft
  version int check (version > 1),
  texts jsonb not null check (coalesce(jsonb_typeof(texts -> 'en') = 'object' and jsonb_typeof(texts -> 'ar') = 'object', false)),
  edited_by uuid not null references users (id),
  edited_at timestamptz not null default now(),
  approved_by uuid references users (id),
  in_use_from timestamptz,
  created_at timestamptz not null default now(),
  unique (purpose, version),
  check ((version is null) = (in_use_from is null) and (version is null) = (approved_by is null))
);
create unique index email_wordings_one_draft on email_wordings (purpose) where in_use_from is null;

-- A text that is or was in use never changes, and no row is deleted. Approving takes the draft as it was saved, at the server's time.
create function app.email_wording_guard() returns trigger
language plpgsql
set search_path = pg_catalog
as $$
begin
  if tg_op in ('DELETE', 'TRUNCATE') then
    raise exception 'email wordings are never deleted' using errcode = '42501';
  end if;
  if tg_op = 'INSERT' then
    if new.in_use_from is not null then
      raise exception 'an email wording starts as a draft' using errcode = '42501';
    end if;
    return new;
  end if;
  if old.in_use_from is not null then
    raise exception 'an email wording that is or was in use is immutable' using errcode = '42501';
  end if;
  if new.purpose is distinct from old.purpose then
    raise exception 'a draft stays with its email' using errcode = '42501';
  end if;
  if new.in_use_from is not null then
    if (new.id, new.texts, new.edited_by, new.edited_at) is distinct from (old.id, old.texts, old.edited_by, old.edited_at) then
      raise exception 'approving does not change the wording: save the draft first' using errcode = '42501';
    end if;
    new.in_use_from := clock_timestamp();
  end if;
  return new;
end $$;
create trigger email_wording_guard before insert or update or delete on email_wordings
  for each row execute function app.email_wording_guard();
create trigger email_wording_no_truncate before truncate on email_wordings
  for each statement execute function app.email_wording_guard();

-- May the session's user edit and approve? A holder of messaging_settings in any country (System Admin).
create function app.can_edit_email_wording() returns boolean
language sql stable security definer
set search_path = pg_catalog, pg_temp
as $$
  select app.setting_uuid('app.user_id') is not null
    and exists (select 1 from public.countries c where app.staff_has_permission(app.setting_uuid('app.user_id'), c.id, 'messaging_settings'))
$$;
revoke all on function app.can_edit_email_wording() from public;
grant execute on function app.can_edit_email_wording() to app_api;

alter table email_wordings enable row level security;
alter table email_wordings force row level security;
create policy wording_read on email_wordings for select to app_api using (true);
create policy wording_insert on email_wordings for insert to app_api
  with check ((select app.can_edit_email_wording()) and edited_by = app.setting_uuid('app.user_id'));
-- Nobody edits or approves in another person's name.
create policy wording_update on email_wordings for update to app_api
  using ((select app.can_edit_email_wording()))
  with check ((select app.can_edit_email_wording())
    and case when in_use_from is null then edited_by else approved_by end = app.setting_uuid('app.user_id'));
-- The worker sends with the text in use; it never sees a draft.
create policy worker_read on email_wordings for select to app_worker using (in_use_from is not null);
revoke all on email_wordings from public, app_worker, app_hooks, app_migrator, app_public;
grant select, insert, update on email_wordings to app_api;
grant select on email_wordings to app_worker;

select app.attach_audit('email_wordings');
