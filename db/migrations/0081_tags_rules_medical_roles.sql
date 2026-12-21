-- Phase 5b, Task 2: the single approved definer read of medical_needs (owner approved 2026-12-21, ruling C1).
-- Runs as the connecting user (a *_roles.sql file, see db/migrate.ts): it creates a role.
--   * app.rule_medical_facts is owned by its own role, app_medical_facts. The only select policies for that role are on
--     medical_needs and persons, and no other function is owned by it, so NO other definer (app_owner) can read medical_needs.
--   * The `medical` gate is in the function: rows only where app.can_medical(country) holds for the calling session.
--   * No free text leaves it: of the condition terms the caller's rules reference, it returns those that match (trimmed,
--     case-insensitive), as the caller spelled them; plus has_condition, evacuated, evacuated_on and urgency.
-- Recovery: forward fix only. To undo, drop the function, the two policies and the role.

do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'app_medical_facts') then
    create role app_medical_facts nologin nobypassrls;
  end if;
end $$;
alter role app_medical_facts nobypassrls;

grant usage on schema app, public to app_medical_facts;
grant select on public.medical_needs, public.persons to app_medical_facts;
grant execute on function app.staff_country_ids() to app_medical_facts;
grant execute on function app.can_medical(uuid) to app_medical_facts;
create policy medical_facts_read on public.medical_needs for select to app_medical_facts using (true);
create policy medical_facts_read on public.persons for select to app_medical_facts using (true);

create function app.rule_medical_facts(p_household_ids uuid[], p_terms text[])
returns table (person_id uuid, has_condition boolean, matched_terms text[], evacuated boolean, evacuated_on date, urgency text)
language sql stable security definer
set search_path = pg_catalog
as $$
  select m.person_id, cardinality(m.conditions) > 0,
    array(select t from unnest(coalesce(p_terms, '{}')) t
          where exists (select 1 from unnest(m.conditions) c where lower(btrim(c)) = lower(btrim(t)))),
    m.evacuated, m.evacuated_on, m.urgency
  from public.medical_needs m
  join public.persons p on p.id = m.person_id and p.country_id = m.country_id
  where p.household_id = any (p_household_ids)
    and m.country_id = any (app.staff_country_ids())
    and app.can_medical(m.country_id)
$$;
alter function app.rule_medical_facts(uuid[], text[]) owner to app_medical_facts;
revoke all on function app.rule_medical_facts(uuid[], text[]) from public;
grant execute on function app.rule_medical_facts(uuid[], text[]) to app_api;
