-- The field app's changes feed (Phase 3c, Task 5).
--
-- 1. A phone's last pull. Task 6 compares it with the time a scanned token was revoked (a handover of a token revoked after the
--    phone last pulled is sent to Needs review). It is set only by app.record_field_pull, for the caller's own package.
-- 2. When a recipient was removed from a list, so the feed can say what changed since the phone's cursor.

alter table field_packages add column last_pulled_at timestamptz;

-- A pull every minute per phone must not fill the audit log: the package row is audited for its creation and completion only.
drop trigger audit_row on field_packages;
create trigger audit_row_insert after insert on field_packages for each row execute function app.audit_row();
create trigger audit_row_complete after update of completed_at on field_packages for each row execute function app.audit_row();

-- The phone read the changes of a distribution just now. Only the signed-in user's own packages of that phone, the latest one.
create function app.record_field_pull(p_distribution uuid, p_device uuid) returns void
language plpgsql security definer
set search_path = pg_catalog
as $$
declare
  me uuid := app.setting_uuid('app.user_id');
begin
  if me is null then
    raise exception 'sign in first' using errcode = '42501';
  end if;
  update public.field_packages set last_pulled_at = now()
   where id = (select p.id from public.field_packages p
                where p.distribution_id = p_distribution and p.device_id = p_device and p.user_id = me
                order by p.generated_at desc, p.id limit 1);
end $$;
revoke all on function app.record_field_pull(uuid, uuid) from public;
grant execute on function app.record_field_pull(uuid, uuid) to app_api;

alter table distribution_recipients add column removed_at timestamptz;
create index distribution_recipients_removed on distribution_recipients (distribution_id, removed_at) where removed_at is not null;

create function app.distribution_recipient_removed_at() returns trigger
language plpgsql
set search_path = pg_catalog
as $$
begin
  if new.status = 'removed' and (tg_op = 'INSERT' or old.status <> 'removed') then
    new.removed_at := now();
  elsif new.status <> 'removed' then
    new.removed_at := null;
  end if;
  return new;
end $$;
create trigger distribution_recipients_removed_at before insert or update of status on distribution_recipients
  for each row execute function app.distribution_recipient_removed_at();
