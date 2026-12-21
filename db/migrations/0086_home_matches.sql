-- Phase 5b, Task 7: possible same home.
--   * home_match_reviews: one row per pair of households whose addresses may be the same home, stored ordered (household_a < household_b,
--     ruling C12). The nightly worker job and the check on intake save write it through app.home_match_record; staff with
--     `beneficiaries` decide it through the API (link, visit, dismiss, undo), their own country only (RLS).
--   * household_links.reason gains 'same_home' (ruling C5). A link made here is stored on the review (link_id), so Undo deletes only it.
--   * A dismissed pair reopens only when either household's address hash differs from the one stored at the decision.
--   * The worker reads only what matching needs (address, housing.sharesWith); never medical data.
-- Recovery: forward fix only (add-only). To undo: drop the functions and the table, delete same_home links, restore the 5-value CHECK.

alter table household_links drop constraint household_links_reason_check;
alter table household_links add constraint household_links_reason_check
  check (reason in ('split_at_intake', 'married_child', 'parents', 'in_laws', 'relative', 'same_home'));

create table home_match_reviews (
  id uuid primary key default gen_random_uuid(),
  country_id uuid not null references countries (id),
  household_a uuid not null,
  household_b uuid not null,
  strength text not null check (strength in ('high', 'medium')),
  reasons jsonb not null default '[]' check (jsonb_typeof(reasons) = 'array'),
  status text not null default 'open' check (status in ('open', 'visit', 'linked', 'dismissed')),
  assigned_to uuid references users (id),
  address_hash_a text not null,
  address_hash_b text not null,
  link_id uuid references household_links (id) on delete set null,
  decided_by uuid references users (id),
  decided_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (household_a < household_b),
  check ((status = 'linked') = (link_id is not null)),
  unique (household_a, household_b),
  foreign key (household_a, country_id) references households (id, country_id),
  foreign key (household_b, country_id) references households (id, country_id)
);
create index home_match_reviews_status on home_match_reviews (country_id, status, created_at);
create index home_match_reviews_b on home_match_reviews (household_b);

alter table home_match_reviews enable row level security;
alter table home_match_reviews force row level security;
create policy country_scope on home_match_reviews for all to app_api
  using (country_id = any (((select app.staff_country_ids())::uuid[])))
  with check (country_id = any (((select app.staff_country_ids())::uuid[])));
create policy owner_read on home_match_reviews for select to app_owner using (true);
create policy owner_insert on home_match_reviews for insert to app_owner with check (true);
create policy owner_update on home_match_reviews for update to app_owner using (true) with check (true);
revoke all on home_match_reviews from public, app_worker, app_hooks, app_migrator, app_public;
grant select, update on home_match_reviews to app_api;
select app.attach_audit('home_match_reviews');

-- Undo of a link: the definer below deletes the one same_home link a review made, nothing else.
create policy owner_unlink on household_links for delete to app_owner using (reason = 'same_home');

-- The address as stored, hashed: a change to any part of it (governorate, area, details) changes the hash.
create function app.home_address_hash(p_address jsonb) returns text
language sql immutable
set search_path = pg_catalog
as $$ select md5(coalesce(p_address::text, '')) $$;
revoke all on function app.home_address_hash(jsonb) from public;
grant execute on function app.home_address_hash(jsonb) to app_api, app_worker;

-- What matching reads, for the worker (no table access): every household that may still share a home (not draft, denied or inactive),
-- or with p_household only those in its country. Address parts and housing.sharesWith only (missing reads as null: unknown).
create function app.home_match_households(p_household uuid default null)
returns table (id uuid, country_id uuid, governorate text, area text, details text, shares_with text)
language sql stable security definer
set search_path = pg_catalog
as $$
  select h.id, h.country_id, h.address ->> 'governorate', h.address ->> 'area', h.address ->> 'details', h.housing ->> 'sharesWith'
  from public.households h
  where h.status not in ('draft', 'denied', 'inactive')
    and (p_household is null or h.country_id = (select x.country_id from public.households x where x.id = p_household))
$$;
revoke all on function app.home_match_households(uuid) from public;
grant execute on function app.home_match_households(uuid) to app_worker;

-- Records one suggested pair (either order). Skipped when the two are already linked (any reason) or were linked here. A new pair
-- opens; an open or visit pair takes the new strength and reasons; a dismissed pair reopens only when either address hash changed.
-- Only the nightly worker (role app_worker) and a session that assumed no app role (the migrator or a superuser in tests) may record
-- any country's pair; every app role session, the API included, only pairs of its own countries (app.country_ids), so a session with no countries records nothing.
create function app.home_match_record(p_a uuid, p_b uuid, p_strength text, p_reasons jsonb) returns text
language plpgsql security definer
set search_path = pg_catalog
as $$
declare
  v_a uuid := least(p_a, p_b);
  v_b uuid := greatest(p_a, p_b);
  ha record;
  hb record;
  r record;
begin
  select h.country_id, app.home_address_hash(h.address) as hash into ha from public.households h where h.id = v_a;
  select h.country_id, app.home_address_hash(h.address) as hash into hb from public.households h where h.id = v_b;
  if ha.country_id is null or hb.country_id is null or ha.country_id <> hb.country_id or v_a = v_b then
    raise exception 'home_match_record: households % and % are not a pair of one country', p_a, p_b using errcode = '22023';
  end if;
  if coalesce(current_setting('role', true), 'none') not in ('app_worker', 'none')
     and not (ha.country_id = any (app.staff_country_ids())) then
    raise exception 'country not in session scope' using errcode = '42501';
  end if;
  if exists (select 1 from public.household_links l
             where (l.household_id = v_a and l.linked_household_id = v_b) or (l.household_id = v_b and l.linked_household_id = v_a)) then
    return 'skipped';
  end if;
  select * into r from public.home_match_reviews m where m.household_a = v_a and m.household_b = v_b for update;
  if not found then
    insert into public.home_match_reviews (country_id, household_a, household_b, strength, reasons, address_hash_a, address_hash_b)
    values (ha.country_id, v_a, v_b, p_strength, p_reasons, ha.hash, hb.hash);
    return 'inserted';
  end if;
  if r.status in ('open', 'visit') then
    update public.home_match_reviews set strength = p_strength, reasons = p_reasons, address_hash_a = ha.hash, address_hash_b = hb.hash, updated_at = now()
    where id = r.id and (strength, reasons, address_hash_a, address_hash_b) is distinct from (p_strength, p_reasons, ha.hash, hb.hash);
    return 'updated';
  end if;
  if r.status = 'dismissed' and (r.address_hash_a <> ha.hash or r.address_hash_b <> hb.hash) then
    update public.home_match_reviews
    set status = 'open', strength = p_strength, reasons = p_reasons, address_hash_a = ha.hash, address_hash_b = hb.hash,
        assigned_to = null, decided_by = null, decided_at = null, updated_at = now()
    where id = r.id;
    return 'reopened';
  end if;
  return 'skipped';
end $$;
revoke all on function app.home_match_record(uuid, uuid, text, jsonb) from public;
grant execute on function app.home_match_record(uuid, uuid, text, jsonb) to app_api, app_worker;

-- Undo of "Same home: link": deletes the link this review made (only that one) and reopens the review. API sessions only, own country.
create function app.home_match_unlink(p_review uuid) returns boolean
language plpgsql security definer
set search_path = pg_catalog
as $$
declare
  r record;
begin
  select m.id, m.country_id, m.link_id into r from public.home_match_reviews m where m.id = p_review and m.status = 'linked' for update;
  if not found or not (r.country_id = any (app.staff_country_ids())) then
    return false;
  end if;
  update public.home_match_reviews set status = 'open', link_id = null, decided_by = null, decided_at = null, updated_at = now() where id = r.id;
  delete from public.household_links where id = r.link_id and reason = 'same_home';
  return true;
end $$;
revoke all on function app.home_match_unlink(uuid) from public;
grant execute on function app.home_match_unlink(uuid) to app_api;
