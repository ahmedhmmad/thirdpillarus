-- Review queue, enrollments and Sharia review links (Phase 2, Task 13).
-- Check lists copy REVIEW_KINDS in packages/shared/src/schemas/review.ts.

create table review_items (
  id uuid primary key default gen_random_uuid(),
  country_id uuid not null references countries (id),
  kind text not null check (kind in ('application', 'safeguarding_visit', 'missing_documents', 'zakat_review')),
  household_id uuid not null,
  person_id uuid,
  assessment_id uuid,
  assigned_to uuid references users (id),
  status text not null default 'open' check (status in ('open', 'done')),
  decision jsonb,
  decided_by uuid references users (id),
  decided_at timestamptz,
  created_by uuid default app.setting_uuid('app.user_id'),
  created_at timestamptz not null default now(),
  check (kind <> 'zakat_review' or person_id is not null),
  check ((status = 'done') = (decided_at is not null)),
  unique (id, country_id),
  foreign key (household_id, country_id) references households (id, country_id),
  foreign key (person_id, country_id) references persons (id, country_id),
  foreign key (assessment_id, country_id) references zakat_assessments (id, country_id)
);
-- One open item per household and kind, and one open zakat review per person.
create unique index review_items_open_household on review_items (household_id, kind) where status = 'open' and kind <> 'zakat_review';
create unique index review_items_open_zakat on review_items (person_id) where status = 'open' and kind = 'zakat_review';
create index review_items_open on review_items (country_id, created_at, id) where status = 'open';
create index review_items_done on review_items (country_id, decided_at desc, id) where status = 'done';
create index review_items_household on review_items (country_id, household_id);

create table enrollments (
  id uuid primary key default gen_random_uuid(),
  country_id uuid not null references countries (id),
  household_id uuid not null,
  person_id uuid,
  program_id uuid not null references programs (id),
  status text not null check (status in ('active', 'waiting_list', 'completed', 'ended')),
  started_on date not null default ((now() at time zone 'utc')::date),
  -- the decision that created it, so an undo removes exactly its own rows
  review_item_id uuid,
  created_by uuid default app.setting_uuid('app.user_id'),
  created_at timestamptz not null default now(),
  foreign key (household_id, country_id) references households (id, country_id),
  foreign key (person_id, country_id) references persons (id, country_id),
  foreign key (review_item_id, country_id) references review_items (id, country_id)
);
create index enrollments_household on enrollments (country_id, household_id);
create index enrollments_program on enrollments (country_id, program_id, household_id);
create unique index enrollments_current on enrollments (household_id, program_id) where person_id is null and status in ('active', 'waiting_list');

-- The Sharia review of one zakat_review item: what the reviewer decided and the assessment that decision wrote.
create table assessment_reviews (
  id uuid primary key default gen_random_uuid(),
  country_id uuid not null references countries (id),
  review_item_id uuid not null unique,
  person_id uuid not null,
  -- the needs_review assessment that raised it (null when a determination expired)
  assessment_id uuid,
  -- the assessment the reviewer's decision wrote
  decision_assessment_id uuid not null,
  assigned_to uuid references users (id),
  decision text not null check (decision in ('eligible', 'not_eligible_nisab', 'not_eligible_banu_hashim', 'not_eligible_non_muslim')),
  reason text not null,
  decided_by uuid not null references users (id),
  decided_at timestamptz not null default now(),
  created_by uuid default app.setting_uuid('app.user_id'),
  created_at timestamptz not null default now(),
  foreign key (review_item_id, country_id) references review_items (id, country_id),
  foreign key (person_id, country_id) references persons (id, country_id),
  foreign key (assessment_id, country_id) references zakat_assessments (id, country_id),
  foreign key (decision_assessment_id, country_id) references zakat_assessments (id, country_id)
);
create index assessment_reviews_person on assessment_reviews (country_id, person_id, decided_at desc);

do $$
declare t text;
begin
  foreach t in array array['review_items', 'enrollments', 'assessment_reviews'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format($p$create policy country_scope on %I for all to app_api, app_public
      using (country_id = any (((select app.staff_country_ids())::uuid[])))
      with check (country_id = any (((select app.staff_country_ids())::uuid[])))$p$, t);
    execute format('create policy owner_read on %I for select to app_owner using (true)', t);
    execute format('revoke all on %I from app_worker, app_hooks, app_migrator, app_public', t);
  end loop;
end $$;
grant select, insert, update on review_items to app_api;
grant select, insert, update, delete on enrollments to app_api;
grant select, insert on assessment_reviews to app_api;

select app.attach_audit('review_items');
select app.attach_audit('enrollments');
select app.attach_audit('assessment_reviews');

-- The worker marks the people whose determination has expired into zakat_review items, once each.
-- It has no country session, so this definer function (owner_read / owner_insert policies) does the work.
-- Only a person's LATEST determination counts, and a person with an open zakat_review item is skipped, so a repeat run adds nothing.
create policy owner_insert on review_items for insert to app_owner with check (true);
create function app.mark_expired_for_review() returns integer
language plpgsql security definer
set search_path = pg_catalog
as $$
declare v_n integer;
begin
  with expired as (
    select p.id as person_id, p.household_id, p.country_id, l.assessment_id
    from public.persons p
    join lateral (select d.assessment_id, d.valid_to from public.zakat_eligibility_determinations d
                   where d.person_id = p.id order by d.valid_from desc, d.created_at desc, d.id limit 1) l on true
    where not p.deceased and l.valid_to is not null and l.valid_to <= now()
      and not exists (select 1 from public.review_items r where r.person_id = p.id and r.kind = 'zakat_review' and r.status = 'open')
  ), ins as (
    insert into public.review_items (country_id, kind, household_id, person_id, assessment_id)
    select country_id, 'zakat_review', household_id, person_id, assessment_id from expired
    on conflict do nothing
    returning 1
  )
  select count(*) into v_n from ins;
  return v_n;
end $$;
revoke all on function app.mark_expired_for_review() from public;
grant execute on function app.mark_expired_for_review() to app_worker;
