-- Household list by index (task-19 staging run). The list sorted by the head's name, which it derived per row: every page
-- built the head and sort name for EVERY household of the country, sorted them, then applied the keyset, so page 20 cost
-- what page 1 did and the work grew with the country.
--
-- households.head_sort_name is now that sort key, kept by a trigger on persons: coalesce(name_ar, name_en) of the earliest
-- head (created_at, id), the same rule the list and the record use, or null when there is no head. The list walks
-- households_list / households_list_status in (head_sort_name collate "ar-x-icu", id) order, applies the keyset and the limit
-- there, and only then looks up the head, the dependents, the programs and the zakat outcome for the 51 rows of the page.
-- persons_head serves those head lookups (and this trigger).

-- Locking: the migration runner applies a file in ONE transaction, so these indexes are built non-concurrently and the backfill
-- updates every household in the same transaction: households and persons are locked against writes (and households rows
-- against reads of the updated rows) until it commits. Fine at first deploy (staging and production hold no families yet).
-- At production volumes, do it as expand steps instead: the column alone, CREATE INDEX CONCURRENTLY outside the runner's
-- transaction, and a batched backfill.
alter table households add column head_sort_name text;

create index households_list on households (country_id, head_sort_name collate "ar-x-icu", id);
create index households_list_status on households (country_id, status, head_sort_name collate "ar-x-icu", id);
create index persons_head on persons (country_id, household_id, created_at, id) where role_in_household = 'head';

-- The trigger and the backfill run as app_owner (FORCE RLS): it reads persons through owner_read and needs this to update
-- (and lock) the household row. Only the definer functions below and the import commit run as app_owner.
create policy owner_head_sort on households for update to app_owner using (true) with check (true);

create function app.refresh_head_sort_name(p_household uuid) returns void
language plpgsql security definer
set search_path = pg_catalog
as $$
begin
  -- lock first: the next statement then sees every head committed before it (READ COMMITTED takes a new snapshot), so two
  -- transactions changing heads of one household cannot leave a stale key behind
  perform 1 from public.households where id = p_household for update;
  update public.households h set head_sort_name = s.v
    from (select (select coalesce(p.name_ar, p.name_en) from public.persons p
                   where p.household_id = p_household and p.role_in_household = 'head'
                   order by p.created_at, p.id limit 1) as v) s
   where h.id = p_household and h.head_sort_name is distinct from s.v;
end $$;
revoke all on function app.refresh_head_sort_name(uuid) from public;

create function app.persons_head_sort() returns trigger
language plpgsql security definer
set search_path = pg_catalog
as $$
begin
  if tg_op = 'INSERT' then
    if new.role_in_household = 'head' then perform app.refresh_head_sort_name(new.household_id); end if;
  elsif tg_op = 'DELETE' then
    if old.role_in_household = 'head' then perform app.refresh_head_sort_name(old.household_id); end if;
  elsif old.role_in_household = 'head' or new.role_in_household = 'head' then
    perform app.refresh_head_sort_name(new.household_id);
    if old.household_id <> new.household_id then perform app.refresh_head_sort_name(old.household_id); end if;
  end if;
  return null;
end $$;
revoke all on function app.persons_head_sort() from public;

create trigger persons_head_sort
  after insert or delete or update of name_ar, name_en, role_in_household, household_id, created_at on persons
  for each row execute function app.persons_head_sort();

-- backfill (households created before this migration)
update households h set head_sort_name = s.v
  from (select distinct on (p.household_id) p.household_id, coalesce(p.name_ar, p.name_en) as v
          from persons p where p.role_in_household = 'head'
         order by p.household_id, p.created_at, p.id) s
 where h.id = s.household_id and h.head_sort_name is distinct from s.v;

analyze households;
analyze persons;
