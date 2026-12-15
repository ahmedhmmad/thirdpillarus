-- Digital IDs: family cards and distribution tokens (Phase 3b, Task 5).
-- Only the SHA-256 of a token is stored; the plaintext exists in the response that issues it and nowhere else.
-- kind values: 'family' (one per household, never expires) and 'distribution' (one per recipient
-- household per distribution).

create table digital_ids (
  id uuid primary key default gen_random_uuid(),
  country_id uuid not null references countries (id),
  household_id uuid not null,
  kind text not null check (kind in ('family', 'distribution')),
  distribution_id uuid references distributions (id),
  token_hash bytea not null unique check (octet_length(token_hash) = 32),
  issued_by uuid not null default app.setting_uuid('app.user_id') references users (id),
  issued_at timestamptz not null default now(),
  revoked_at timestamptz,
  revoked_by uuid references users (id),
  revoke_reason text,
  foreign key (household_id, country_id) references households (id, country_id),
  check ((kind = 'distribution') = (distribution_id is not null)),
  check ((revoked_at is null) = (revoked_by is null) and (revoked_at is null) = (revoke_reason is null))
);
-- one live card per household and kind (and per distribution for distribution tokens)
create unique index digital_ids_one_live on digital_ids (household_id, kind, distribution_id) nulls not distinct
  where revoked_at is null;
create index digital_ids_distribution on digital_ids (distribution_id) where distribution_id is not null;

-- A revoked token stays revoked, and only the revocation columns can ever change (the grant also says so).
create function app.digital_id_guard() returns trigger
language plpgsql
set search_path = pg_catalog
as $$
begin
  if old.revoked_at is not null then
    raise exception 'a revoked digital id cannot change' using errcode = '23514';
  end if;
  if new.token_hash <> old.token_hash or new.household_id <> old.household_id or new.kind <> old.kind
     or new.distribution_id is distinct from old.distribution_id or new.country_id <> old.country_id then
    raise exception 'only the revocation of a digital id can change' using errcode = '23514';
  end if;
  return new;
end $$;
create trigger digital_ids_guard before update on digital_ids
  for each row execute function app.digital_id_guard();

alter table digital_ids enable row level security;
alter table digital_ids force row level security;
create policy country_scope on digital_ids for all to app_api
  using (country_id = any (((select app.staff_country_ids())::uuid[])))
  with check (country_id = any (((select app.staff_country_ids())::uuid[])));
create policy owner_read on digital_ids for select to app_owner using (true);

revoke all on digital_ids from app_api, app_worker, app_hooks, app_migrator, app_public;
grant select, insert on digital_ids to app_api;
grant update (revoked_at, revoked_by, revoke_reason) on digital_ids to app_api;

select app.attach_audit('digital_ids', array['token_hash']);
