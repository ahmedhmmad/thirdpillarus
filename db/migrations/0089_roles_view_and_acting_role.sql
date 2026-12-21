-- Roles decision (2026-12-21): System Admin sets the system up and watches; it does no family or money work.
--   * distributions_view (new): read-only distributions, held by System Admin (list, detail, recipients, signed sheets).
--   * programs_view (new): the read-only Programs page (programs, eligibility rules), held by Case Worker.
--   * System Admin no longer holds records_edit (editing a family): separation of duties for zakat funds.
--   * audit_log.acting_role: the role the action was done under (set per request as app.acting_role by the API;
--     NULL for the worker, hooks and anything without a staff session). One user may hold System Admin plus a country role.
-- The TypeScript constants in packages/shared/src/permissions.ts are the source; db/reporting.test.ts compares the two.
-- Recovery: forward fix only (re-insert the role_permissions row; the column and the new functions are additive).

insert into app.known_permissions (permission) values ('distributions_view'), ('programs_view');

insert into app.role_permissions (role, permission) values
  ('system_admin', 'distributions_view'),
  ('case_worker', 'programs_view');

delete from app.role_permissions where role = 'system_admin' and permission = 'records_edit';

alter table audit_log add column acting_role text;

-- Same bodies as 0004, plus acting_role.
create or replace function app.audit_row() returns trigger
language plpgsql security definer
set search_path = pg_catalog, public
as $$
declare
  old_j jsonb := case when tg_op = 'INSERT' then null else to_jsonb(old) end;
  new_j jsonb := case when tg_op = 'DELETE' then null else to_jsonb(new) end;
  sens text[] := coalesce(tg_argv, '{}'::text[]);
  changed text[];
  rid text;
begin
  select coalesce(array_agg(k order by k), '{}') into changed
  from (
    select k from jsonb_object_keys(coalesce(new_j, old_j)) k
    where old_j is null or new_j is null or (old_j -> k) is distinct from (new_j -> k)
  ) s;

  if tg_op = 'UPDATE' and changed = '{}' then
    return new;
  end if;

  rid := coalesce(new_j ->> 'id', old_j ->> 'id');
  insert into audit_log (table_name, row_id, action, before, after, changed_fields, user_id, request_id, kind, acting_role)
  values (
    tg_table_name, rid, tg_op,
    old_j - sens, new_j - sens, changed,
    app.setting_uuid('app.user_id'),
    nullif(current_setting('app.request_id', true), ''),
    'row',
    nullif(current_setting('app.acting_role', true), '')
  );
  return coalesce(new, old);
end $$;

create or replace function app.audit_business(kind text, reason text, context jsonb default null)
returns bigint
language sql security definer
set search_path = pg_catalog, public
as $$
  insert into audit_log (action, user_id, request_id, kind, reason, context, acting_role)
  values (kind, app.setting_uuid('app.user_id'), nullif(current_setting('app.request_id', true), ''),
          'business', reason, context, nullif(current_setting('app.acting_role', true), ''))
  returning id
$$;
