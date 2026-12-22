-- Needs review: program suggestions and "application needed" (plan 2026-12-22, Task 6, decision 10).
--   * program_suggestion: an approved family newly matches a program's rules. One open item per household and program. Opened by the
--     nightly worker job; decided by an approver (review_items.decision). The item names the program only, never why it matched.
--     Rules that read medical answers are left to Program fit, where each reader sees only what they may: the job never asks for them.
--   * application_needed: staff note that a person needs their own application. One open item per person.
--   * program_suggestions: the matches already dealt with. 'known' (it matched when the family was first looked at, or its item was
--     opened), or 'denied' with a hash of the family's facts then: the same facts are never suggested again.
--   * program_suggestion_baselines: the families the job has looked at. What a family matches the first time is recorded, not suggested.
--   * review_items.note is private text, so its value stays out of the audit trail (audit_row masks it).
-- Recovery: forward fix only (add-only). To undo: drop the two functions, the two tables, the owner_read policy and the two columns,
-- restore review_items_open_household (0022) and the kind check of 0094.

alter table review_items add column program_id uuid references programs (id);
alter table review_items add column note text check (note is null or (length(trim(note)) > 0 and length(note) <= 500));
alter table review_items drop constraint review_items_kind_check;
alter table review_items add constraint review_items_kind_check
  check (kind in ('application', 'safeguarding_visit', 'missing_documents', 'zakat_review', 'message_problem', 'reply', 'outside_aid',
                  'program_suggestion', 'application_needed'));
alter table review_items add constraint review_items_program check ((kind = 'program_suggestion') = (program_id is not null));
alter table review_items add constraint review_items_applicant check (kind <> 'application_needed' or person_id is not null);

drop index review_items_open_household;
create unique index review_items_open_household on review_items (household_id, kind)
  where status = 'open' and kind not in ('zakat_review', 'program_suggestion', 'application_needed');
create unique index review_items_open_suggestion on review_items (household_id, program_id) where status = 'open' and kind = 'program_suggestion';
create unique index review_items_open_applicant on review_items (person_id) where status = 'open' and kind = 'application_needed';

select app.attach_audit('review_items', array['note']);

create table program_suggestions (
  household_id uuid not null,
  program_id uuid not null references programs (id),
  country_id uuid not null references countries (id),
  status text not null check (status in ('known', 'denied')),
  facts_hash text not null,
  updated_at timestamptz not null default now(),
  primary key (household_id, program_id),
  foreign key (household_id, country_id) references households (id, country_id)
);
create table program_suggestion_baselines (
  household_id uuid primary key,
  country_id uuid not null references countries (id),
  created_at timestamptz not null default now(),
  foreign key (household_id, country_id) references households (id, country_id)
);

do $$
declare t text;
begin
  foreach t in array array['program_suggestions', 'program_suggestion_baselines'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format($p$create policy country_scope on %I for all to app_api
      using (country_id = any (((select app.staff_country_ids())::uuid[])))
      with check (country_id = any (((select app.staff_country_ids())::uuid[])))$p$, t);
    execute format('create policy owner_all on %I for all to app_owner using (true) with check (true)', t);
    execute format('revoke all on %I from public, app_worker, app_hooks, app_migrator, app_public', t);
  end loop;
end $$;
-- The API writes only a denial and its undo; the baselines are the job's alone.
grant select, insert, update on program_suggestions to app_api;
select app.attach_audit('program_suggestions', array['facts_hash']);
select app.attach_audit('program_suggestion_baselines');

create policy owner_read on program_fit_decisions for select to app_owner using (true);

-- What the job evaluates: each country's active programs and their rules.
create function app.suggestion_programs()
returns table (country_id uuid, program_id uuid, rules jsonb)
language sql stable security definer
set search_path = pg_catalog
as $$
  select pc.country_id, p.id, r.rules
  from public.programs p
  join public.program_countries pc on pc.program_id = p.id
  join public.program_rules r on r.program_id = p.id
  where p.active and jsonb_array_length(r.rules) > 0
$$;
revoke all on function app.suggestion_programs() from public;
grant execute on function app.suggestion_programs() to app_worker;

-- One batch of approved families, in id order, with the facts household rules read (the same as householdRuleFacts in the API).
-- No names, no contact details and no medical answers.
create function app.suggestion_households(p_after uuid, p_limit int)
returns table (id uuid, country_id uuid, family_type text, governorate text, housing text, member_count int, head_id uuid, tags jsonb, enrolments jsonb)
language sql stable security definer
set search_path = pg_catalog
as $$
  select h.id, h.country_id, h.family_type, h.address ->> 'governorate', h.housing ->> 'type',
    (select count(*)::int from public.persons p where p.household_id = h.id and not p.deceased),
    (select p.id from public.persons p where p.household_id = h.id and not p.deceased and p.role_in_household = 'head' order by p.created_at, p.id limit 1),
    coalesce((select jsonb_object_agg(x.person_id, x.keys) from (
      select pt.person_id, jsonb_agg(t.key order by t.key) as keys
      from public.person_tags pt join public.tags t on t.id = pt.tag_id join public.persons p on p.id = pt.person_id
      where p.household_id = h.id group by pt.person_id) x), '{}'::jsonb),
    coalesce((select jsonb_agg(jsonb_build_object('programId', e.program_id, 'status', e.status)) from public.enrollments e where e.household_id = h.id), '[]'::jsonb)
  from public.households h
  where h.status in ('active', 'active_imported') and (p_after is null or h.id > p_after)
  order by h.id limit p_limit
$$;
revoke all on function app.suggestion_households(uuid, int) from public;
grant execute on function app.suggestion_households(uuid, int) to app_worker;

-- Records what one family matches now. p_matched: every condition holds; p_failed: at least one is known not to hold; a program in
-- neither list (switched off, or an answer is missing) is left exactly as it is.
--   * A family seen for the first time: its matches become known, nothing opens.
--   * A new match opens an item, unless the family is in the program, waits for it, or was decided "not now" for it.
--   * A denied match opens again only when the family's facts differ from those at the denial.
--   * A match that is gone is forgotten and its open item closes, as does an item the family no longer needs.
create function app.record_program_matches(p_household uuid, p_matched uuid[], p_failed uuid[], p_facts text)
returns table (opened integer, closed integer)
language plpgsql security definer
set search_path = pg_catalog
as $$
declare
  v_country uuid;
  v_first boolean;
  v_open uuid[];
  v_hash text := md5(p_facts);
begin
  opened := 0;
  closed := 0;
  select h.country_id into v_country from public.households h where h.id = p_household and h.status in ('active', 'active_imported');
  if v_country is null then return next; return; end if;

  insert into public.program_suggestion_baselines (household_id, country_id) values (p_household, v_country) on conflict do nothing;
  v_first := found;

  select coalesce(array_agg(m.program_id), '{}') into v_open
  from public.program_countries m
  left join public.program_suggestions s on s.household_id = p_household and s.program_id = m.program_id
  where m.country_id = v_country and m.program_id = any (p_matched) and not v_first
    and (s.program_id is null or (s.status = 'denied' and s.facts_hash <> v_hash))
    and not app.suggestion_settled(p_household, m.program_id);

  insert into public.program_suggestions as s (household_id, program_id, country_id, status, facts_hash)
  select p_household, m.program_id, v_country, 'known', v_hash
  from public.program_countries m where m.country_id = v_country and m.program_id = any (p_matched)
  on conflict (household_id, program_id) do update set status = 'known', facts_hash = excluded.facts_hash, updated_at = now()
    where s.status = 'denied' and s.facts_hash <> excluded.facts_hash;
  delete from public.program_suggestions s
  where s.household_id = p_household and s.program_id = any (p_failed) and (s.status = 'known' or s.facts_hash <> v_hash);

  update public.review_items r set status = 'done', decision = '{"auto": "not_needed"}'::jsonb, decided_at = now()
  where r.household_id = p_household and r.kind = 'program_suggestion' and r.status = 'open'
    and (r.program_id = any (p_failed) or app.suggestion_settled(p_household, r.program_id));
  get diagnostics closed = row_count;

  insert into public.review_items (country_id, kind, household_id, program_id)
  select v_country, 'program_suggestion', p_household, x from unnest(v_open) x
  on conflict do nothing;
  get diagnostics opened = row_count;
  return next;
end $$;

-- Nothing to suggest: the family is in the program, waits for it, or staff decided "not now" at program fit.
create function app.suggestion_settled(p_household uuid, p_program uuid) returns boolean
language sql stable security definer
set search_path = pg_catalog
as $$
  select exists (select 1 from public.enrollments e where e.household_id = p_household and e.program_id = p_program and e.status in ('active', 'waiting_list'))
      or exists (select 1 from public.program_fit_decisions d where d.household_id = p_household and d.program_id = p_program and d.decision = 'not_now')
$$;
revoke all on function app.suggestion_settled(uuid, uuid) from public;
revoke all on function app.record_program_matches(uuid, uuid[], uuid[], text) from public;
grant execute on function app.record_program_matches(uuid, uuid[], uuid[], text) to app_worker;
