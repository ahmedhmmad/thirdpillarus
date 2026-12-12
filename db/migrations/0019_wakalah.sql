-- Wakalah authorizations (Phase 2): scoped, versioned, recorded per person.
-- Check lists copy WAKALAH_SCOPES and CONSENT_METHODS from packages/shared/src/schemas/families.ts.

-- Global reference: which event types and methods a scope covers. Phase 2 leaves it empty; Phase 3 adds the event types and the hard check.
create table wakalah_scope_uses (
  scope text not null check (scope in ('orphan', 'rent', 'school', 'other')),
  event_type text not null,
  method text not null,
  primary key (scope, event_type, method)
);
alter table wakalah_scope_uses enable row level security;
alter table wakalah_scope_uses force row level security;
create policy read_all on wakalah_scope_uses for select to app_api, app_worker, app_hooks, app_public using (true);
create policy owner_read on wakalah_scope_uses for select to app_owner using (true);
revoke all on wakalah_scope_uses from public;
grant select on wakalah_scope_uses to app_api, app_worker, app_hooks, app_public;

create table wakalah_authorizations (
  id uuid primary key default gen_random_uuid(),
  country_id uuid not null references countries (id),
  -- the principal
  person_id uuid not null,
  -- self, or the guardian for a child
  signed_by_person_id uuid not null,
  on_behalf_of_minor boolean not null default false,
  scopes text[] not null check (cardinality(scopes) >= 1 and scopes <@ array['orphan', 'rent', 'school', 'other']),
  other_project text,
  wording_version text not null,
  consent_method text not null check (consent_method in ('signature', 'thumbprint', 'verbal_witness')),
  witness_name text,
  witness_name_2 text,
  staff_user_id uuid not null,
  valid_from date not null default current_date,
  -- null = until revoked
  valid_until date,
  revoked_at timestamptz,
  revoked_by uuid,
  revoke_reason text,
  created_by uuid default app.setting_uuid('app.user_id'),
  created_at timestamptz not null default now(),
  check (not ('other' = any (scopes)) or other_project is not null),
  check (consent_method <> 'verbal_witness' or (witness_name is not null and witness_name_2 is not null)),
  check (on_behalf_of_minor = (signed_by_person_id <> person_id)),
  check (valid_until is null or valid_until >= valid_from),
  check ((revoked_at is null) = (revoked_by is null) and (revoked_at is null) = (revoke_reason is null)),
  foreign key (person_id, country_id) references persons (id, country_id),
  foreign key (signed_by_person_id, country_id) references persons (id, country_id)
);
create index wakalah_person on wakalah_authorizations (country_id, person_id, created_at desc);

-- Only the three revoke columns may change, and only once.
create function app.wakalah_guard() returns trigger
language plpgsql
set search_path = pg_catalog
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'wakalah rows are immutable' using errcode = '42501';
  end if;
  if (to_jsonb(new) - 'revoked_at' - 'revoked_by' - 'revoke_reason') is distinct from (to_jsonb(old) - 'revoked_at' - 'revoked_by' - 'revoke_reason') then
    raise exception 'wakalah rows are immutable: only the revoke columns may change' using errcode = '42501';
  end if;
  if old.revoked_at is not null then
    raise exception 'wakalah is already revoked' using errcode = '42501';
  end if;
  return new;
end $$;
create trigger wakalah_guard before update or delete on wakalah_authorizations
  for each row execute function app.wakalah_guard();

alter table wakalah_authorizations enable row level security;
alter table wakalah_authorizations force row level security;
create policy country_scope on wakalah_authorizations for all to app_api, app_public
  using (country_id = any (((select app.staff_country_ids())::uuid[])))
  with check (country_id = any (((select app.staff_country_ids())::uuid[])));
create policy owner_read on wakalah_authorizations for select to app_owner using (true);
revoke all on wakalah_authorizations from app_worker, app_hooks, app_migrator, app_public;
grant select, insert on wakalah_authorizations to app_api;
grant update (revoked_at, revoked_by, revoke_reason) on wakalah_authorizations to app_api;

select app.attach_audit('wakalah_authorizations');
