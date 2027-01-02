-- New family emails that staff send by hand (owner, 2027-01-02): a System Admin makes one, staff send it from a family's page to one person of it.
--   * email_templates: its name (staff only) and whether staff still see it. It is never deleted: messages already sent name it.
--   * its words are an ordinary email wording (0128): a draft, then versions, with purpose 'custom' and the template's id. There is no original text,
--     so until a version is in use it cannot be sent.
--   * outbox_messages.email_template_id: a row with template 'custom_email' and, like a staff reply (0077), no purpose: it is no automatic
--     message type, so no type switch or WhatsApp template applies. Consent, the pauses, quiet hours and the stop link do.
-- Recovery: forward fix only (add-only; the replaced checks are supersets).
create table email_templates (
  id uuid primary key default gen_random_uuid(),
  name text not null check (name = btrim(name) and char_length(name) between 1 and 80),
  hidden boolean not null default false,
  created_by uuid not null references users (id),
  created_at timestamptz not null default now()
);
create unique index email_templates_name on email_templates (lower(name));

alter table email_templates enable row level security;
alter table email_templates force row level security;
create policy template_read on email_templates for select to app_api using (true);
create policy template_insert on email_templates for insert to app_api
  with check ((select app.can_edit_email_wording()) and created_by = app.setting_uuid('app.user_id'));
create policy template_update on email_templates for update to app_api
  using ((select app.can_edit_email_wording())) with check ((select app.can_edit_email_wording()));
revoke all on email_templates from public, app_api, app_worker, app_hooks, app_migrator, app_public;
grant select, insert, update (name, hidden) on email_templates to app_api;
select app.attach_audit('email_templates');

alter table email_wordings add column template_id uuid references email_templates (id);
alter table email_wordings drop constraint email_wordings_purpose_check;
alter table email_wordings add constraint email_wordings_purpose_check check (purpose in
  ('invitation', 'application_received', 'approval_digital_id', 'waiting_list', 'not_approved', 'additional_document', 'distribution_reminder', 'custom'));
alter table email_wordings add constraint email_wordings_template check ((purpose = 'custom') = (template_id is not null));
-- one draft, and one of each version, per email: an automatic one has no template
alter table email_wordings drop constraint email_wordings_purpose_version_key;
create unique index email_wordings_one_version on email_wordings (purpose, template_id, version) nulls not distinct where version is not null;
drop index email_wordings_one_draft;
create unique index email_wordings_one_draft on email_wordings (purpose, template_id) nulls not distinct where in_use_from is null;

-- As 0128, and a draft stays with its template too.
create or replace function app.email_wording_guard() returns trigger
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
  if (new.purpose, new.template_id) is distinct from (old.purpose, old.template_id) then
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

alter table outbox_messages add column email_template_id uuid references email_templates (id);
alter table outbox_messages add constraint outbox_custom_email check
  ((template = 'custom_email') = (email_template_id is not null) and (email_template_id is null or (channel = 'email' and recipient_kind = 'household' and purpose is null)));
alter table outbox_messages drop constraint household_has_target;
alter table outbox_messages add constraint household_has_target check (
  recipient_kind <> 'household' or (
    (purpose is not null or template in ('free_text', 'custom_email')) and country_id is not null and language is not null
    and (
      (status = 'suppressed' and contact_kind is null and phone_number_id is null and email is null)
      or (contact_kind = 'phone' and phone_number_id is not null and email is null and channel in ('whatsapp', 'sms'))
      or (contact_kind = 'email' and email is not null and phone_number_id is null and channel = 'email')
    )
  )
);
