-- Phase 5b, Task 3: the nightly retag job (worker) reads and writes tags through definer functions, as zakat-recheck does (ruling C2).
--   * app_owner definers read households, persons, person_relations and tags, and write person_tags / person_tag_history.
--   * Medical facts: app.worker_medical_facts, owned by app_medical_facts (NOT app_owner), executable by app_worker only. Like
--     app.rule_medical_facts it returns no free text: flags, evacuated_on, urgency and which of the rule's terms match. The
--     worker holds no `medical` setting, so the execute grant is the gate. Its output only feeds tags; the worker never stores
--     or sends it anywhere. app_owner still has no read on medical_needs.
-- Needs the role app_medical_facts (infra/scripts/medical-facts-role.sql); without it this migration stops before changing anything.
-- Recovery: forward fix only. To undo, drop the five functions and the four owner policies.

do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'app_medical_facts') then
    raise exception 'Role app_medical_facts is missing. Run infra/scripts/db-bootstrap.sql (or infra/scripts/medical-facts-role.sql) as the master account first, per docs/runbooks/medical-facts-role.md, then deploy again.';
  end if;
end $$;

create policy owner_read on person_tags for select to app_owner using (true);
create policy owner_write on person_tags for insert to app_owner with check (true);
create policy owner_delete on person_tags for delete to app_owner using (true);
create policy owner_read on person_tag_history for select to app_owner using (true);
create policy owner_write on person_tag_history for insert to app_owner with check (true);
create policy owner_close on person_tag_history for update to app_owner using (true) with check (true);

-- One batch of household ids, in id order, after p_after (null = from the start).
create function app.retag_households(p_after uuid, p_limit int)
returns setof uuid
language sql stable security definer
set search_path = pg_catalog
as $$
  select h.id from public.households h where p_after is null or h.id > p_after order by h.id limit p_limit
$$;
revoke all on function app.retag_households(uuid, int) from public;
grant execute on function app.retag_households(uuid, int) to app_worker;

-- The active tags and their rules.
create function app.retag_tags()
returns table (id uuid, rules jsonb)
language sql stable security definer
set search_path = pg_catalog
as $$
  select t.id, t.rules from public.tags t where t.active order by t.sort_order, t.id
$$;
revoke all on function app.retag_tags() from public;
grant execute on function app.retag_tags() to app_worker;

-- The people of the households: the answers tag rules read (no medical answers), whether deceased, and the tags they hold.
create function app.retag_people(p_households uuid[])
returns table (person_id uuid, household_id uuid, gender text, marital_status text, dob text, role text, father text, mother text, held uuid[], deceased boolean)
language sql stable security definer
set search_path = pg_catalog
as $$
  select p.id, p.household_id, p.gender, p.marital_status, p.dob::text, p.role_in_household,
    (select r.status from public.person_relations r where r.person_id = p.id and r.relation = 'father' order by r.created_at desc limit 1),
    (select r.status from public.person_relations r where r.person_id = p.id and r.relation = 'mother' order by r.created_at desc limit 1),
    array(select pt.tag_id from public.person_tags pt where pt.person_id = p.id), p.deceased
  from public.persons p
  where p.household_id = any (p_households)
  order by p.household_id, p.id
$$;
revoke all on function app.retag_people(uuid[]) from public;
grant execute on function app.retag_people(uuid[]) to app_worker;

-- Adds and removes a person's tags as of p_on, keeping person_tag_history: an added tag opens a row, a removed one closes it.
create function app.apply_person_tags(p_person uuid, p_add uuid[], p_remove uuid[], p_on date)
returns void
language plpgsql security definer
set search_path = pg_catalog
as $$
declare v_country uuid;
begin
  select p.country_id into v_country from public.persons p where p.id = p_person;
  if v_country is null then return; end if;
  with ins as (
    insert into public.person_tags (person_id, country_id, tag_id, since)
    select p_person, v_country, t, p_on from unnest(coalesce(p_add, '{}')) t
    on conflict do nothing returning tag_id
  )
  insert into public.person_tag_history (person_id, country_id, tag_id, added_on) select p_person, v_country, ins.tag_id, p_on from ins;
  with del as (
    delete from public.person_tags pt where pt.person_id = p_person and pt.tag_id = any (coalesce(p_remove, '{}')) returning pt.tag_id
  )
  update public.person_tag_history h set removed_on = greatest(p_on, h.added_on)
  from del where h.person_id = p_person and h.tag_id = del.tag_id and h.removed_on is null;
end
$$;
revoke all on function app.apply_person_tags(uuid, uuid[], uuid[], date) from public;
grant execute on function app.apply_person_tags(uuid, uuid[], uuid[], date) to app_worker;

-- The worker's medical facts: same output as app.rule_medical_facts, for every country (the job retags all households).
create function app.worker_medical_facts(p_household_ids uuid[], p_terms text[])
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
$$;
revoke all on function app.worker_medical_facts(uuid[], text[]) from public;
grant execute on function app.worker_medical_facts(uuid[], text[]) to app_worker;
grant create on schema app to app_medical_facts;
alter function app.worker_medical_facts(uuid[], text[]) owner to app_medical_facts;
revoke create on schema app from app_medical_facts;

comment on table medical_needs is 'Restricted medical answers. Only app.rule_medical_facts (0081) and app.worker_medical_facts (0082), both owned by app_medical_facts, may read these rows as a definer.';
