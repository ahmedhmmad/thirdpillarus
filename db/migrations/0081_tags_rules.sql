-- Phase 5b, Task 2: tags, the tags a person holds (and their history), and program rules.
--   * tags and program_rules are global (no country): readable by every staff session, written only through the API by holders of
--     `tags` / `programs` (the API checks the permission). Every write is audited by the row trigger.
--   * person_tags and person_tag_history carry the person's country and follow persons: the country scope.
--   * Tags are added only by the rule engine (Task 3); staff never add or remove one by hand.
--
-- MEDICAL EXCEPTION (owner approved, 2026-12-21, ruling C1). 0021_documents.sql says no definer function may read medical_needs.
-- This migration adds the single approved exception: app.rule_medical_facts returns ONLY what tag and program rules need
-- (condition list, has-condition flag, evacuated, evacuated_on, urgency) so tags do not depend on the saving user's `medical`
-- permission and the nightly job can retag. The API never returns these values to staff without `medical`: only the resulting
-- tags. No other definer function may read medical_needs.
-- Recovery: forward fix only (add-only; new tables start with the 7 seeded tags). To undo, drop the function, policy, column and tables.

alter table medical_needs add column evacuated_on date;
comment on table medical_needs is 'Restricted medical answers. Only app.rule_medical_facts (0081, owner approved) may read these rows as a definer.';

create table tags (
  id uuid primary key default gen_random_uuid(),
  key text not null unique check (key ~ '^[a-z][a-z0-9_]{0,49}$'),
  name_en text not null check (length(trim(name_en)) between 1 and 100),
  name_ar text not null check (length(trim(name_ar)) between 1 and 100),
  scope text not null default 'person' check (scope = 'person'),
  rules jsonb not null default '[]' check (jsonb_typeof(rules) = 'array'),
  active boolean not null default true,
  sort_order int not null default 0,
  updated_at timestamptz not null default now()
);

create table person_tags (
  person_id uuid not null,
  country_id uuid not null references countries (id),
  tag_id uuid not null references tags (id),
  since date not null default ((now() at time zone 'utc')::date),
  primary key (person_id, tag_id),
  foreign key (person_id, country_id) references persons (id, country_id)
);
create index person_tags_country on person_tags (country_id, person_id);

create table person_tag_history (
  id uuid primary key default gen_random_uuid(),
  person_id uuid not null,
  country_id uuid not null references countries (id),
  tag_id uuid not null references tags (id),
  added_on date not null,
  removed_on date,
  check (removed_on is null or removed_on >= added_on),
  foreign key (person_id, country_id) references persons (id, country_id)
);
create index person_tag_history_person on person_tag_history (country_id, person_id, tag_id);

create table program_rules (
  program_id uuid primary key references programs (id),
  rules jsonb not null default '[]' check (jsonb_typeof(rules) = 'array'),
  updated_at timestamptz not null default now()
);

revoke all on tags, program_rules, person_tags, person_tag_history from public, app_hooks, app_migrator, app_public, app_worker;
grant select, insert, update on tags, program_rules to app_api;

alter table person_tags enable row level security;
alter table person_tags force row level security;
create policy country_scope on person_tags for all to app_api
  using (country_id = any (((select app.staff_country_ids())::uuid[])))
  with check (country_id = any (((select app.staff_country_ids())::uuid[])));
alter table person_tag_history enable row level security;
alter table person_tag_history force row level security;
create policy country_scope on person_tag_history for all to app_api
  using (country_id = any (((select app.staff_country_ids())::uuid[])))
  with check (country_id = any (((select app.staff_country_ids())::uuid[])));
grant select, insert, update, delete on person_tags to app_api;
grant select, insert, update on person_tag_history to app_api;

select app.attach_audit('tags');
select app.attach_audit('program_rules');

-- The 7 tags of the mockup, in its order. Fields and operators are those of packages/shared/src/rules.
insert into tags (key, name_en, name_ar, rules, sort_order) values
  ('widow', 'Widow', 'أرملة',
   '[{"field":"sex","op":"is","value":"female"},{"field":"marital","op":"is","value":"widowed"},{"field":"ageYears","op":"more_than","value":17}]', 1),
  ('widower', 'Widower', 'أرمل',
   '[{"field":"sex","op":"is","value":"male"},{"field":"marital","op":"is","value":"widowed"}]', 2),
  ('amputee', 'Amputee', 'مبتور الأطراف',
   '[{"field":"conditions","op":"includes","value":"amputee"}]', 3),
  ('new_medical_evacuee', 'New Medical Evacuee', 'مُجلى طبيًا حديثًا',
   '[{"field":"hasCondition","op":"is","value":true},{"field":"evacuated","op":"is","value":true},{"field":"monthsSinceEvacuation","op":"at_most","value":6}]', 4),
  ('medical_case', 'Medical Case', 'حالة طبية',
   '[{"field":"hasCondition","op":"is","value":true},{"field":"evacuated","op":"is","value":true},{"field":"monthsSinceEvacuation","op":"more_than","value":6}]', 5),
  ('cancer_patient', 'Cancer Patient', 'مريض سرطان',
   '[{"field":"hasCondition","op":"is","value":true},{"field":"conditions","op":"includes","value":"cancer"}]', 6),
  ('orphan', 'Orphan', 'يتيم',
   '[{"field":"fatherDeceased","op":"is","value":true},{"field":"ageYears","op":"at_most","value":17}]', 7);

-- The single approved definer read of medical_needs (see the header). Rows only for persons of the given households
-- within the caller's staff countries; the worker (no staff countries) is given access in Task 3 through its own function.
create policy owner_rule_facts on medical_needs for select to app_owner using (true);
create function app.rule_medical_facts(p_household_ids uuid[])
returns table (person_id uuid, has_condition boolean, conditions text[], evacuated boolean, evacuated_on date, urgency text)
language sql stable security definer
set search_path = pg_catalog
as $$
  select m.person_id, cardinality(m.conditions) > 0, m.conditions, m.evacuated, m.evacuated_on, m.urgency
  from public.medical_needs m
  join public.persons p on p.id = m.person_id and p.country_id = m.country_id
  where p.household_id = any (p_household_ids)
    and m.country_id = any (app.staff_country_ids())
$$;
revoke all on function app.rule_medical_facts(uuid[]) from public;
grant execute on function app.rule_medical_facts(uuid[]) to app_api;

-- Rule save check (ruling C9): of the given question ids, those a published form of ANY country makes optional. Tag and program
-- rules are global, so the check spans every country, not only the saving admin's. Returns question ids only.
create function app.published_optional_questions(p_ids text[])
returns setof text
language sql stable security definer
set search_path = pg_catalog
as $$
  select distinct q from public.form_versions f, unnest(p_ids) q
  where f.status = 'published' and f.overrides -> q ->> 'required' = 'false'
$$;
revoke all on function app.published_optional_questions(text[]) from public;
grant execute on function app.published_optional_questions(text[]) to app_api;
