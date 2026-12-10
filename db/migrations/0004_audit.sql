create schema if not exists app authorization app_owner;
grant usage on schema app to app_api, app_worker, app_hooks, app_public, app_migrator;

create table audit_log (
  id bigserial primary key,
  at timestamptz not null default now(),
  table_name text,
  row_id text,
  action text not null,
  before jsonb,
  after jsonb,
  changed_fields text[],
  user_id uuid,
  request_id text,
  kind text not null check (kind in ('row', 'business')),
  reason text,
  context jsonb
);
create index audit_log_at_idx on audit_log (at);
create index audit_log_table_row_idx on audit_log (table_name, row_id);

-- Add-only: nobody (not even the owner) can change or remove history.
create function app.audit_log_immutable() returns trigger
language plpgsql
set search_path = pg_catalog, public
as $$
begin
  raise exception 'audit_log is add-only (% not permitted)', tg_op using errcode = '42501';
end $$;

create trigger audit_log_no_update before update or delete on audit_log
  for each row execute function app.audit_log_immutable();
create trigger audit_log_no_truncate before truncate on audit_log
  for each statement execute function app.audit_log_immutable();

-- No direct writes for anyone but the owner (via SECURITY DEFINER functions).
revoke all on audit_log from public;
revoke all on sequence audit_log_id_seq from public;
grant select on audit_log to app_worker;

-- Missing or empty settings become NULL, never an error.
create function app.setting_uuid(name text) returns uuid
language sql stable
set search_path = pg_catalog, public
as $$ select nullif(current_setting(name, true), '')::uuid $$;

-- Generic row trigger. TG_ARGV holds the sensitive column names: their values
-- never reach the log, only the fact that they changed.
create function app.audit_row() returns trigger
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
  insert into audit_log (table_name, row_id, action, before, after, changed_fields, user_id, request_id, kind)
  values (
    tg_table_name, rid, tg_op,
    old_j - sens, new_j - sens, changed,
    app.setting_uuid('app.user_id'),
    nullif(current_setting('app.request_id', true), ''),
    'row'
  );
  return coalesce(new, old);
end $$;

create function app.attach_audit(tbl regclass, sensitive_columns text[] default '{}')
returns void
language plpgsql
set search_path = pg_catalog, public
as $$
declare
  args text := '';
  c text;
begin
  foreach c in array sensitive_columns loop
    if not exists (select 1 from pg_attribute
                   where attrelid = tbl and attname = c and attnum > 0 and not attisdropped) then
      raise exception 'attach_audit: column % does not exist on %', c, tbl;
    end if;
    args := args || (case when args = '' then '' else ', ' end) || quote_literal(c);
  end loop;
  execute format('drop trigger if exists audit_row on %s', tbl);
  execute format(
    'create trigger audit_row after insert or update or delete on %s for each row execute function app.audit_row(%s)',
    tbl, args);
end $$;

create function app.audit_business(kind text, reason text, context jsonb default null)
returns bigint
language sql security definer
set search_path = pg_catalog, public
as $$
  insert into audit_log (action, user_id, request_id, kind, reason, context)
  values (kind, app.setting_uuid('app.user_id'), nullif(current_setting('app.request_id', true), ''),
          'business', reason, context)
  returning id
$$;

revoke all on function app.audit_row(), app.audit_log_immutable(), app.attach_audit(regclass, text[]),
  app.audit_business(text, text, jsonb), app.setting_uuid(text) from public;
grant execute on function app.audit_business(text, text, jsonb) to app_api, app_worker;
grant execute on function app.setting_uuid(text) to app_api, app_worker;

select app.attach_audit('users');
select app.attach_audit('user_country_roles');
select app.attach_audit('user_permission_overrides');
select app.attach_audit('countries');
select app.attach_audit('programs');
