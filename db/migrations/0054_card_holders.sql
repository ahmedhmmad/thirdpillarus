-- Phase 4b, Task 1 (4/6): cardholders and the digital family ID. digital_ids gains kind 'digital', the holder (a person of
-- the household, role head | spouse | representative) and an encrypted copy of the token (null: older cards never had one).
-- Existing family tokens are backfilled to the household head. The backfill only adds the holder: no token is revoked,
-- reissued or otherwise changed, and every token_hash stays as it was.
-- Uniqueness becomes one live token per (household, kind, distribution, holder).
-- Recovery: forward fix only. To go back, restore the old index and drop the new columns in a later migration.

alter table digital_ids
  add column holder_person_id uuid,
  add column holder_role text check (holder_role in ('head', 'spouse', 'representative')),
  add column token_ciphertext bytea;

alter table digital_ids
  add constraint digital_ids_holder_fk foreign key (holder_person_id, country_id) references persons (id, country_id),
  add constraint digital_ids_holder_pair check ((holder_person_id is null) = (holder_role is null)),
  -- a digital ID always has a holder (the legacy 'family' rows may lack one only if their household has no head)
  add constraint digital_ids_digital_holder check (kind <> 'digital' or holder_person_id is not null);

-- kind check: a superset of the old values; 'distribution' stays tied to distribution_id by the existing check
alter table digital_ids drop constraint digital_ids_kind_check;
alter table digital_ids add constraint digital_ids_kind_check check (kind in ('family', 'distribution', 'digital'));

-- the guard now also freezes the holder and the ciphertext
create or replace function app.digital_id_guard() returns trigger
language plpgsql
set search_path = pg_catalog
as $$
begin
  if old.revoked_at is not null then
    raise exception 'a revoked digital id cannot change' using errcode = '23514';
  end if;
  if new.token_hash <> old.token_hash or new.household_id <> old.household_id or new.kind <> old.kind
     or new.distribution_id is distinct from old.distribution_id or new.country_id <> old.country_id
     or new.holder_person_id is distinct from old.holder_person_id or new.holder_role is distinct from old.holder_role
     or new.token_ciphertext is distinct from old.token_ciphertext then
    raise exception 'only the revocation of a digital id can change' using errcode = '23514';
  end if;
  return new;
end $$;

-- Backfill: holder = the household head, role 'head', for existing family cards (revoked ones too, so history is
-- consistent). Like 0030, the migration steps outside RLS and the guard for this one statement: the guard refuses any
-- change to a revoked row, and the owner has no update policy. A seed/backfill is not a business event: keep it out of audit.
alter table digital_ids no force row level security;
alter table digital_ids disable trigger digital_ids_guard;
alter table digital_ids disable trigger audit_row;
update digital_ids d set holder_person_id = p.id, holder_role = 'head'
from persons p
where d.kind = 'family' and p.household_id = d.household_id and p.country_id = d.country_id
  and p.role_in_household = 'head'
  and p.id = (select min(h.id::text)::uuid from persons h
              where h.household_id = d.household_id and h.country_id = d.country_id and h.role_in_household = 'head');
alter table digital_ids enable trigger audit_row;
alter table digital_ids enable trigger digital_ids_guard;
alter table digital_ids force row level security;

drop index digital_ids_one_live;
create unique index digital_ids_one_live on digital_ids (household_id, kind, distribution_id, holder_person_id) nulls not distinct
  where revoked_at is null;
create index digital_ids_holder on digital_ids (holder_person_id) where holder_person_id is not null;

-- token_ciphertext is as sensitive as token_hash: never in the audit log
select app.attach_audit('digital_ids', array['token_hash', 'token_ciphertext']);
