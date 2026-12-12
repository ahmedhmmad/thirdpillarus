-- Zakat: settings versions, assessments and eligibility determinations (Phase 2).
-- Check lists copy ZAKAT_OUTCOMES and ZakatSettingsInputSchema from packages/shared/src/schemas/zakat.ts.

-- Global (country_id null) or per-country; every change is a new row, never an update.
create table zakat_settings_versions (
  id uuid primary key default gen_random_uuid(),
  country_id uuid references countries (id),
  gold_nisab_grams numeric not null check (gold_nisab_grams > 0),
  silver_nisab_grams numeric not null check (silver_nisab_grams > 0),
  threshold_metal text not null check (threshold_metal in ('gold', 'silver')),
  price_source text not null check (price_source in ('global', 'local')),
  banu_hashim_may_receive boolean not null,
  -- null = ad hoc (no scheduled reassessment)
  reassess_months smallint check (reassess_months in (6, 12, 24)),
  child_rule text not null check (child_rule in ('follow_guardian', 'own_wealth_only')),
  reason text not null,
  reference text not null,
  effective_from timestamptz not null default now(),
  created_by uuid default app.setting_uuid('app.user_id'),
  created_at timestamptz not null default now()
);
create index zakat_settings_versions_lookup on zakat_settings_versions (country_id, effective_from desc);

create table zakat_assessments (
  id uuid primary key default gen_random_uuid(),
  country_id uuid not null references countries (id),
  person_id uuid not null,
  answers jsonb not null,
  settings_version_id uuid references zakat_settings_versions (id),
  rate_ids uuid[] not null default '{}',
  nisab_usd_minor bigint,
  net_wealth_usd_minor bigint,
  outcome text not null check (outcome in ('eligible', 'not_eligible_nisab', 'not_eligible_banu_hashim', 'not_eligible_non_muslim', 'needs_review')),
  reasons text[] not null default '{}',
  close_to_nisab boolean not null default false,
  change_reason_kind text not null check (change_reason_kind in ('intake', 'change', 'correction', 'recheck', 'import')),
  change_detail text,
  created_by uuid default app.setting_uuid('app.user_id'),
  created_at timestamptz not null default now(),
  unique (id, country_id),
  foreign key (person_id, country_id) references persons (id, country_id)
);
create index zakat_assessments_person on zakat_assessments (country_id, person_id, created_at desc);

create table zakat_eligibility_determinations (
  id uuid primary key default gen_random_uuid(),
  country_id uuid not null references countries (id),
  person_id uuid not null,
  status text not null check (status in ('eligible', 'not_eligible_nisab', 'not_eligible_banu_hashim', 'not_eligible_non_muslim', 'needs_review')),
  reason text,
  valid_from timestamptz not null default now(),
  -- the scheduled end of validity, or the moment a newer determination replaced this one; null = open and ad hoc
  valid_to timestamptz,
  assessment_id uuid not null,
  rate_ids uuid[] not null default '{}',
  settings_version_id uuid references zakat_settings_versions (id),
  created_by uuid default app.setting_uuid('app.user_id'),
  created_at timestamptz not null default now(),
  check (valid_to is null or valid_to >= valid_from),
  foreign key (person_id, country_id) references persons (id, country_id),
  foreign key (assessment_id, country_id) references zakat_assessments (id, country_id)
);
create unique index zakat_determinations_open on zakat_eligibility_determinations (person_id) where valid_to is null;
create index zakat_determinations_person on zakat_eligibility_determinations (country_id, person_id, valid_from desc);

-- Immutability: settings versions and assessments never change; a determination changes only in valid_to.
create function app.zakat_immutable_guard() returns trigger
language plpgsql
set search_path = pg_catalog
as $$
begin
  raise exception '% rows are immutable', tg_table_name using errcode = '42501';
end $$;

create function app.zakat_determination_guard() returns trigger
language plpgsql
set search_path = pg_catalog
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'determinations are immutable' using errcode = '42501';
  end if;
  if (to_jsonb(new) - 'valid_to') is distinct from (to_jsonb(old) - 'valid_to') then
    raise exception 'determinations are immutable: only valid_to may change' using errcode = '42501';
  end if;
  return new;
end $$;

create trigger zakat_settings_versions_guard before update or delete on zakat_settings_versions
  for each row execute function app.zakat_immutable_guard();
create trigger zakat_assessments_guard before update or delete on zakat_assessments
  for each row execute function app.zakat_immutable_guard();
create trigger zakat_determinations_guard before update or delete on zakat_eligibility_determinations
  for each row execute function app.zakat_determination_guard();

alter table zakat_settings_versions enable row level security;
alter table zakat_settings_versions force row level security;
-- Global rows are readable by any staff session, country rows by that country's staff.
create policy settings_read on zakat_settings_versions for select to app_api
  using (country_id is null or country_id = any (((select app.staff_country_ids())::uuid[])));
create policy settings_insert on zakat_settings_versions for insert to app_api
  with check (country_id is null or country_id = any (((select app.staff_country_ids())::uuid[])));
create policy owner_read on zakat_settings_versions for select to app_owner using (true);
revoke all on zakat_settings_versions from app_worker, app_hooks, app_migrator, app_public;
grant select, insert on zakat_settings_versions to app_api;

do $$
declare t text;
begin
  foreach t in array array['zakat_assessments', 'zakat_eligibility_determinations'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format($p$create policy country_scope on %I for all to app_api, app_public
      using (country_id = any (((select app.staff_country_ids())::uuid[])))
      with check (country_id = any (((select app.staff_country_ids())::uuid[])))$p$, t);
    execute format('create policy owner_read on %I for select to app_owner using (true)', t);
    execute format('revoke all on %I from app_worker, app_hooks, app_migrator, app_public', t);
    execute format('grant select, insert on %I to app_api', t);
  end loop;
end $$;
grant update (valid_to) on zakat_eligibility_determinations to app_api;

select app.attach_audit('zakat_settings_versions');
select app.attach_audit('zakat_assessments', array['answers']);
select app.attach_audit('zakat_eligibility_determinations');
