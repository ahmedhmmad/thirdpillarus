-- Reporting (Phase 4a, Task 2): the SQL permission helper, period snapshots, refresh state, frozen exports, the metric
-- functions and the export job functions. Metric definitions are calls 1, 1b, 4, 10a, 12, 14 and 16 of
-- docs/plans/2026-12-15-bms-phase-4a-dashboard-exports.md. Calc version 1.
-- Medical tables are never read here. Snapshots hold totals and internal staff/program ids only: no names, no person or
-- household ids, no phone numbers.

-- ---- the permission helper (call 1b)
-- The API's permission decision (PermissionsService.decide) lives in TypeScript. These tables are a copy of
-- ROLE_PERMISSIONS and LOCKED so a definer function can ask the same question. db/reporting.test.ts compares them with the
-- TypeScript constants, and apps/api/src/modules/reporting/permission-sql.e2e.test.ts compares the function with the API,
-- so a change to permissions.ts fails a test until a migration updates the tables.
create table app.role_permissions (
  role text not null,
  permission text not null,
  primary key (role, permission)
);
create table app.locked_permissions (
  permission text not null,
  role text not null,
  primary key (permission, role)
);
revoke all on app.role_permissions, app.locked_permissions from public, app_api, app_worker, app_hooks, app_public, app_migrator;

insert into app.role_permissions (role, permission) values
  ('system_admin', 'dashboard'),
  ('system_admin', 'beneficiaries'),
  ('system_admin', 'records'),
  ('system_admin', 'records_edit'),
  ('system_admin', 'locations'),
  ('system_admin', 'messages'),
  ('system_admin', 'export'),
  ('system_admin', 'audit'),
  ('system_admin', 'form_editor'),
  ('system_admin', 'country_settings'),
  ('system_admin', 'programs'),
  ('system_admin', 'tags'),
  ('system_admin', 'document_types'),
  ('system_admin', 'zakat_settings'),
  ('system_admin', 'users'),
  ('system_admin', 'approve_applications'),
  ('system_admin', 'approve_overrides'),
  ('system_admin', 'partners'),
  ('country_manager', 'dashboard'),
  ('country_manager', 'intake'),
  ('country_manager', 'beneficiaries'),
  ('country_manager', 'records'),
  ('country_manager', 'records_edit'),
  ('country_manager', 'distributions'),
  ('country_manager', 'locations'),
  ('country_manager', 'messages'),
  ('country_manager', 'export'),
  ('country_manager', 'audit'),
  ('country_manager', 'tags'),
  ('country_manager', 'zakat_assessment'),
  ('country_manager', 'zakat_review'),
  ('country_manager', 'approve_applications'),
  ('country_manager', 'approve_overrides'),
  ('country_manager', 'assistance_log'),
  ('country_manager', 'partners'),
  ('finance', 'dashboard'),
  ('finance', 'rates'),
  ('finance', 'ledger_record_spend'),
  ('finance', 'ledger_payout_revoke'),
  ('case_worker', 'dashboard'),
  ('case_worker', 'intake'),
  ('case_worker', 'beneficiaries'),
  ('case_worker', 'records'),
  ('case_worker', 'records_edit'),
  ('case_worker', 'zakat_assessment'),
  ('case_worker', 'distributions'),
  ('case_worker', 'assistance_log'),
  ('intake_only', 'intake'),
  ('view_only', 'dashboard'),
  ('view_only', 'beneficiaries'),
  ('view_only', 'records'),
  ('sharia_reviewer', 'zakat_settings'),
  ('sharia_reviewer', 'zakat_review');

insert into app.locked_permissions (permission, role) values
  ('document_types', 'system_admin'),
  ('country_settings', 'system_admin'),
  ('programs', 'system_admin'),
  ('users', 'system_admin'),
  ('zakat_settings', 'system_admin'),
  ('zakat_settings', 'sharia_reviewer'),
  ('rates', 'finance'),
  ('ledger_record_spend', 'finance'),
  ('ledger_payout_revoke', 'finance'),
  ('approve_applications', 'country_manager'),
  ('approve_applications', 'system_admin'),
  ('approve_overrides', 'country_manager'),
  ('approve_overrides', 'system_admin');

-- Every name in PERMISSIONS (including `medical`, which no role holds). The API ignores overrides naming anything else.
create table app.known_permissions (permission text primary key);
revoke all on app.known_permissions from public, app_api, app_worker, app_hooks, app_public, app_migrator;
insert into app.known_permissions (permission) values
  ('dashboard'), ('intake'), ('beneficiaries'), ('records'), ('records_edit'), ('medical'), ('distributions'), ('locations'),
  ('messages'), ('zakat_assessment'), ('export'), ('audit'), ('form_editor'), ('country_settings'),
  ('programs'), ('tags'), ('document_types'), ('zakat_settings'),
  ('approve_applications'), ('approve_overrides'), ('rates'), ('ledger_record_spend'), ('ledger_payout_revoke'),
  ('users'), ('zakat_review'), ('assistance_log'), ('partners');

-- Mirrors PermissionsService.decide: a role in the country is required (system_admin anywhere counts everywhere); a role
-- confers a permission unless it is locked and the role is not on the locked list; a revoke override wins; a grant override
-- adds the permission only when it is not locked or one of the user's roles is on the locked list. No direct grant: the
-- definer functions below use it.
create function app.staff_has_permission(p_user uuid, p_country uuid, p_perm text) returns boolean
language plpgsql stable security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_roles text[];
  v_locked_roles text[];
  v_locked boolean;
  v_effect text;
begin
  if not exists (select 1 from app.known_permissions k where k.permission = p_perm) then
    return false;
  end if;
  select coalesce(array_agg(distinct r.role), '{}') into v_roles
    from (select ucr.role from public.user_country_roles ucr where ucr.user_id = p_user and ucr.country_id = p_country
          union
          select ucr.role from public.user_country_roles ucr where ucr.user_id = p_user and ucr.role = 'system_admin') r;
  if cardinality(v_roles) = 0 then
    return false;
  end if;
  select coalesce(array_agg(l.role), '{}') into v_locked_roles from app.locked_permissions l where l.permission = p_perm;
  v_locked := cardinality(v_locked_roles) > 0;
  select o.effect into v_effect from public.user_permission_overrides o
   where o.user_id = p_user and o.country_id = p_country and o.permission = p_perm;
  if v_effect = 'revoke' then
    return false;
  end if;
  if exists (select 1 from app.role_permissions rp
              where rp.permission = p_perm and rp.role = any (v_roles) and (not v_locked or rp.role = any (v_locked_roles))) then
    return true;
  end if;
  if v_effect = 'grant' then
    return not v_locked or v_roles && v_locked_roles;
  end if;
  return false;
end $$;
revoke all on function app.staff_has_permission(uuid, uuid, text) from public;

-- ---- snapshots (call 3, 10a)
-- A derived cache of report_figures_internal, one row per country, standard period and refresh run. It is written only by
-- app.report_refresh, so it is not audited: every row can be recomputed from audited source tables.
create sequence app.report_snapshot_version;

create table report_snapshots (
  country_id uuid not null references countries (id),
  period_kind text not null check (period_kind in ('month', 'd30', 'quarter', 'year')),
  period_from date not null,
  period_to date not null,
  version bigint not null default nextval('app.report_snapshot_version'),
  calc_version integer not null,
  -- SnapshotFiguresSchema
  figures jsonb not null,
  as_of timestamptz not null,
  primary key (country_id, period_kind, version),
  check (period_from <= period_to)
);
create index report_snapshots_as_of on report_snapshots (as_of);

-- The newest row of each (country, period). security_invoker: the caller's RLS applies.
create view report_snapshots_latest with (security_invoker = true) as
  select distinct on (s.country_id, s.period_kind) s.*
    from report_snapshots s
   order by s.country_id, s.period_kind, s.version desc;

alter table report_snapshots enable row level security;
alter table report_snapshots force row level security;
create policy country_read on report_snapshots for select to app_api
  using (country_id = any (((select app.staff_country_ids())::uuid[])));
create policy owner_all on report_snapshots for all to app_owner using (true) with check (true);
revoke all on report_snapshots, report_snapshots_latest from public, app_api, app_worker, app_hooks, app_migrator, app_public;
grant select on report_snapshots, report_snapshots_latest to app_api;

-- ---- refresh state: one row; the worker works through the definer functions below
create table report_refresh_state (
  id boolean primary key default true check (id),
  dirty_at timestamptz,
  last_started_at timestamptz,
  last_finished_at timestamptz,
  last_error text
);
insert into report_refresh_state (id) values (true);
alter table report_refresh_state enable row level security;
alter table report_refresh_state force row level security;
create policy owner_all on report_refresh_state for all to app_owner using (true) with check (true);
revoke all on report_refresh_state from public, app_api, app_worker, app_hooks, app_migrator, app_public;

-- ---- exports (call 12, 16)
-- The request freezes report_data on the server; the worker renders only that. A statement's report_data holds a name:
-- it is visible to the requester only, emptied 7 days after the file expires, and kept out of the audit log.
create table report_exports (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('dashboard', 'statement')),
  country_ids uuid[] not null check (cardinality(country_ids) between 1 and 20),
  required_any text[] not null check (cardinality(required_any) > 0),
  params jsonb not null,
  lang text not null check (lang in ('en', 'ar')),
  display_time_zone text not null,
  status text not null default 'queued' check (status in ('queued', 'running', 'done', 'failed')),
  file_name text not null,
  report_data jsonb,
  data_as_of timestamptz not null,
  resolved_periods jsonb,
  schema_version integer not null,
  calc_version integer,
  s3_key text,
  size_bytes integer,
  error text,
  error_params jsonb,
  attempt_count integer not null default 0,
  last_attempt_at timestamptz,
  heartbeat_at timestamptz,
  job_id uuid,
  expires_at timestamptz,
  requested_by uuid not null default app.setting_uuid('app.user_id') references users (id),
  created_at timestamptz not null default now(),
  started_at timestamptz,
  finished_at timestamptz
);
create index report_exports_requester on report_exports (requested_by, created_at desc);
create index report_exports_status on report_exports (status, heartbeat_at);

-- Moves are one way: queued -> running -> done | failed, running -> queued (a released attempt), queued -> failed (the
-- sweeper). done and failed are final.
create function app.export_status_guard() returns trigger
language plpgsql
set search_path = pg_catalog, pg_temp
as $$
begin
  if new.status <> old.status and not (
       (old.status = 'queued' and new.status in ('running', 'failed'))
    or (old.status = 'running' and new.status in ('queued', 'done', 'failed'))) then
    raise exception 'status cannot move from % to %', old.status, new.status using errcode = '23514';
  end if;
  return new;
end $$;
revoke all on function app.export_status_guard() from public;
create trigger report_exports_status before update on report_exports
  for each row execute function app.export_status_guard();

alter table report_exports enable row level security;
alter table report_exports force row level security;
create policy own_read on report_exports for select to app_api
  using (requested_by = app.setting_uuid('app.user_id'));
create policy own_insert on report_exports for insert to app_api
  with check (requested_by = app.setting_uuid('app.user_id')
    and status = 'queued' and attempt_count = 0 and s3_key is null and size_bytes is null and error is null
    and error_params is null and heartbeat_at is null and last_attempt_at is null and started_at is null
    and finished_at is null and job_id is null and expires_at is null);
create policy owner_all on report_exports for all to app_owner using (true) with check (true);
revoke all on report_exports from public, app_api, app_worker, app_hooks, app_migrator, app_public;
grant select, insert on report_exports to app_api;
select app.attach_audit('report_exports', '{report_data}');

alter table staff_notifications drop constraint staff_notifications_kind_check;
alter table staff_notifications add constraint staff_notifications_kind_check
  check (kind in ('zakat_changes', 'override_added', 'export_threshold'));

-- The figures read assistance_events by country and date, and find a reversal by the event it reverses (unique index).
create index assistance_events_country_date on assistance_events (country_id, event_date);

-- ---- functions
create function app.report_calc_version() returns integer
language sql stable security definer
set search_path = pg_catalog, pg_temp
as $$ select 1 $$;
revoke all on function app.report_calc_version() from public;
grant execute on function app.report_calc_version() to app_api, app_worker;

-- The one definition of every dashboard number (call 4), for one country and one period. No grant: only the definer
-- functions below call it. Timestamps are converted to the country's local date before they meet the period; event_date is
-- already local. Counts are integers, money is a string of minor units. Every source table is read with an explicit
-- country filter.
create function app.report_figures_internal(p_country uuid, p_from date, p_to date) returns jsonb
language plpgsql stable security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_tz text;
  v_today date;
  v_adults bigint; v_deps bigint; v_unknown bigint; v_families bigint;
  v_attention jsonb;
  v_reg jsonb; v_apps jsonb; v_assist jsonb; v_reach jsonb; v_partners jsonb;
  v_staff uuid[]; v_programs uuid[]; v_pp jsonb;
begin
  select c.time_zone into v_tz from public.countries c where c.id = p_country;
  if not found then
    raise exception 'country % not found', p_country using errcode = 'P0002';
  end if;
  v_today := (now() at time zone v_tz)::date;

  -- 4.1 current: ages on today in the country's zone
  select count(*) filter (where p.dob is not null and date_part('year', age(v_today, p.dob)) >= 18),
         count(*) filter (where p.dob is not null and date_part('year', age(v_today, p.dob)) < 18),
         count(*) filter (where p.dob is null)
    into v_adults, v_deps, v_unknown
    from public.persons p
    join public.households h on h.id = p.household_id and h.country_id = p_country
   where p.country_id = p_country and h.status in ('active', 'active_imported') and not p.deceased;
  select count(*) into v_families from public.households h
   where h.country_id = p_country and h.status in ('active', 'active_imported');

  v_attention := (
    select jsonb_build_object(
      'openReview', jsonb_build_object(
        'application', count(*) filter (where r.kind = 'application'),
        'missing_documents', count(*) filter (where r.kind = 'missing_documents'),
        'safeguarding_visit', count(*) filter (where r.kind = 'safeguarding_visit'),
        'zakat_review', count(*) filter (where r.kind = 'zakat_review')))
      from public.review_items r where r.country_id = p_country and r.status = 'open');
  v_attention := v_attention || (
    select jsonb_build_object(
      'assistanceNeedsReview', count(*) filter (where e.flag_needs_review),
      'duplicates', count(*) filter (where e.flag_duplicate),
      'pendingRateEvents', count(*) filter (where e.flag_pending_rate))
      from public.assistance_events e
     where e.country_id = p_country and (e.flag_needs_review or e.flag_duplicate or e.flag_pending_rate));
  v_attention := v_attention || jsonb_build_object(
    'reversalRequests', (select count(*) from public.reversal_requests q where q.country_id = p_country and q.status = 'open'),
    'distributionsWithoutSheet', (
      select count(*) from public.distributions d
       where d.country_id = p_country and d.status = 'closed' and d.closed_without_sheet
         and not exists (select 1 from public.signed_sheets s where s.distribution_id = d.id and s.country_id = p_country and s.removed_at is null)));

  -- 4.2 period: registrations (local approval date; local creation date for imported families)
  select jsonb_build_object('newFamilies', count(distinct h.id),
                            'newAdults', count(p.id) filter (where p.dob is not null and date_part('year', age(v_today, p.dob)) >= 18))
    into v_reg
    from public.households h
    left join public.persons p on p.household_id = h.id and p.country_id = p_country and not p.deceased
   where h.country_id = p_country and h.status in ('active', 'active_imported')
     and (case when h.status = 'active_imported' then (h.created_at at time zone v_tz)::date
               else (h.approved_at at time zone v_tz)::date end) between p_from and p_to;

  -- applications: received by local creation date; decided by local decision date. Auto-settled items have no decision key.
  select jsonb_build_object(
      'received', count(*) filter (where (r.created_at at time zone v_tz)::date between p_from and p_to),
      'approved', count(*) filter (where dd.d = 'approve'),
      'waitingList', count(*) filter (where dd.d = 'waiting_list'),
      'denied', count(*) filter (where dd.d = 'deny'),
      'secondsApproved', coalesce(sum(extract(epoch from r.decided_at - r.created_at)) filter (where dd.d = 'approve'), 0)::bigint,
      'secondsWaitingList', coalesce(sum(extract(epoch from r.decided_at - r.created_at)) filter (where dd.d = 'waiting_list'), 0)::bigint,
      'secondsDenied', coalesce(sum(extract(epoch from r.decided_at - r.created_at)) filter (where dd.d = 'deny'), 0)::bigint)
    into v_apps
    from public.review_items r
    cross join lateral (select case when r.status = 'done' and (r.decided_at at time zone v_tz)::date between p_from and p_to
                                    then r.decision ->> 'decision' end as d) dd
   where r.country_id = p_country and r.kind = 'application';

  -- assistance: an original has no reverses_event_id, a reversal has one
  select jsonb_build_object(
      'events', count(*) filter (where e.reverses_event_id is null),
      'reversalEvents', count(*) filter (where e.reverses_event_id is not null),
      'pendingRateEvents', count(*) filter (where e.reverses_event_id is null and e.flag_pending_rate),
      'grossUsdMinor', coalesce(sum(e.usd_amount_minor) filter (where e.reverses_event_id is null), 0)::text,
      'reversedUsdMinor', coalesce(sum(abs(e.usd_amount_minor)) filter (where e.reverses_event_id is not null), 0)::text,
      'netUsdMinor', (coalesce(sum(e.usd_amount_minor) filter (where e.reverses_event_id is null), 0)
                      - coalesce(sum(abs(e.usd_amount_minor)) filter (where e.reverses_event_id is not null), 0))::text),
    coalesce(array_agg(distinct e.created_by) filter (where e.reverses_event_id is null and e.created_by is not null), '{}'),
    coalesce(array_agg(distinct e.program_id) filter (where e.reverses_event_id is null), '{}')
    into v_assist, v_staff, v_programs
    from public.assistance_events e
   where e.country_id = p_country and (case when e.reverses_event_id is null then e.event_date else (e.created_at at time zone v_tz)::date end) between p_from and p_to;
  v_assist := v_assist || jsonb_build_object(
    'staff', cardinality(v_staff),
    'programs', cardinality(v_programs),
    'byProgram', (
      select coalesce(jsonb_agg(jsonb_build_object('programId', x.program_id, 'nameEn', pr.name_en, 'nameAr', pr.name_ar,
                                                   'events', x.events, 'netUsdMinor', x.net::text) order by pr.name_en, x.program_id), '[]')
        from (select e.program_id, count(*) filter (where e.reverses_event_id is null) as events,
                     coalesce(sum(e.usd_amount_minor) filter (where e.reverses_event_id is null), 0)
                       - coalesce(sum(abs(e.usd_amount_minor)) filter (where e.reverses_event_id is not null), 0) as net
                from public.assistance_events e
               where e.country_id = p_country and (case when e.reverses_event_id is null then e.event_date else (e.created_at at time zone v_tz)::date end) between p_from and p_to
               group by e.program_id) x
        join public.programs pr on pr.id = x.program_id),
    'byCurrency', (
      select coalesce(jsonb_agg(jsonb_build_object('currency', x.currency, 'grossMinor', x.gross::text, 'reversedMinor', x.reversed::text, 'netMinor', x.net::text)
                                order by x.currency), '[]')
        from (select e.currency::text as currency,
                     coalesce(sum(e.amount_minor) filter (where e.reverses_event_id is null), 0) as gross,
                     coalesce(sum(-e.amount_minor) filter (where e.reverses_event_id is not null), 0) as reversed,
                     coalesce(sum(e.amount_minor) filter (where e.reverses_event_id is null), 0)
                       - coalesce(sum(-e.amount_minor) filter (where e.reverses_event_id is not null), 0) as net
                from public.assistance_events e
               where e.country_id = p_country and (case when e.reverses_event_id is null then e.event_date else (e.created_at at time zone v_tz)::date end) between p_from and p_to
               group by e.currency) x));

  -- reach: people of effective events only (original, in the period, no reversal row points at it), ages on p_to
  with eff as (
    select distinct e.person_id from public.assistance_events e
     where e.country_id = p_country and e.event_date between p_from and p_to and e.reverses_event_id is null
       and not exists (select 1 from public.assistance_events r where r.country_id = p_country and r.reverses_event_id = e.id)),
  served as (
    select distinct p.household_id from public.persons p join eff on eff.person_id = p.id where p.country_id = p_country),
  mem as (
    select p.gender, case when p.dob is null then null else greatest(date_part('year', age(p_to, p.dob)), 0) end as yrs
      from public.persons p join served s on s.household_id = p.household_id
     where p.country_id = p_country and not p.deceased)
  select jsonb_build_object(
      'directBeneficiaries', (select count(*) from eff),
      'householdsServed', (select count(*) from served),
      'householdMembersReached', count(*),
      'gender', jsonb_build_object('female', count(*) filter (where gender = 'female'), 'male', count(*) filter (where gender = 'male'),
                                   'unknown', count(*) filter (where gender is null)),
      'age', jsonb_build_object(
        'a0_5', count(*) filter (where yrs <= 5), 'a6_12', count(*) filter (where yrs between 6 and 12),
        'a13_17', count(*) filter (where yrs between 13 and 17), 'a18_35', count(*) filter (where yrs between 18 and 35),
        'a36_59', count(*) filter (where yrs between 36 and 59), 'a60', count(*) filter (where yrs >= 60),
        'unknown', count(*) filter (where yrs is null)))
    into v_reach from mem;

  -- 4.3 all time: this country's closed distributions, the run each closed on, one row per partner
  with al as (
    select f.partner_id, d.id as distribution_id, a.household_id, e.person_id, e.usd_amount_minor
      from public.distribution_allocations a
      join public.distribution_funding f on f.id = a.funding_id and f.partner_id is not null
      join public.distributions d on d.id = a.distribution_id and d.country_id = p_country and d.status = 'closed' and a.run_no = d.allocation_run
      join public.assistance_events e on e.id = a.event_id and e.country_id = p_country and e.status = 'recorded'
     where a.country_id = p_country),
  agg as (
    select al.partner_id, count(distinct al.distribution_id) as distributions, count(distinct al.household_id) as families,
           count(distinct al.person_id) as people, coalesce(sum(al.usd_amount_minor), 0) as usd
      from al group by al.partner_id)
  select coalesce(jsonb_agg(jsonb_build_object(
           'partnerId', agg.partner_id, 'name', pt.name, 'country', coalesce(pt.country, ''),
           'programs', (select count(*) from public.program_partners pp where pp.partner_id = agg.partner_id),
           'distributions', agg.distributions, 'families', agg.families, 'people', agg.people, 'usdMinor', agg.usd::text)
         order by pt.name, agg.partner_id), '[]'),
         coalesce((select jsonb_object_agg(g.partner_id::text, g.programs)
                     from (select pp.partner_id, jsonb_agg(pp.program_id order by pp.program_id) as programs
                             from public.program_partners pp where pp.partner_id in (select agg2.partner_id from agg agg2) group by pp.partner_id) g), '{}')
    into v_partners, v_pp
    from agg join public.partners pt on pt.id = agg.partner_id;

  return jsonb_build_object(
    'calcVersion', app.report_calc_version(),
    'current', jsonb_build_object(
      'activeFamilies', v_families, 'activeAdults', v_adults, 'dependents', v_deps, 'ageUnknown', v_unknown,
      'applicationsPending', (v_attention -> 'openReview' ->> 'application')::bigint,
      'attention', v_attention),
    'period', jsonb_build_object('registrations', v_reg, 'applications', v_apps, 'assistance', v_assist, 'reach', v_reach),
    'allTime', jsonb_build_object('partners', v_partners),
    'distinct', jsonb_build_object('staffIds', to_jsonb(v_staff), 'programIds', to_jsonb(v_programs), 'partnerProgramIds', v_pp));
end $$;
revoke all on function app.report_figures_internal(uuid, date, date) from public;

-- The dashboard's live read (custom ranges): the session user must hold `dashboard` in every country asked for, and each
-- country must be in the session's scope. current_user is the function owner here, so the user comes from the same
-- session setting that RLS trusts.
create function app.report_figures_api(p_countries uuid[], p_from date, p_to date)
returns table (country_id uuid, figures jsonb)
language plpgsql stable security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_user uuid := app.setting_uuid('app.user_id');
  v_scope uuid[] := app.staff_country_ids();
  c uuid;
begin
  if v_user is null then
    raise exception 'insufficient_privilege: sign in again; the dashboard needs a signed-in staff member' using errcode = '42501';
  end if;
  for c in select distinct u from unnest(p_countries) u loop
    if not (c = any (v_scope)) or not app.staff_has_permission(v_user, c, 'dashboard') then
      raise exception 'insufficient_privilege: the dashboard permission is needed in every country asked for; ask a Country Manager or System Admin to grant it' using errcode = '42501';
    end if;
  end loop;
  return query
    select x.c, app.report_figures_internal(x.c, p_from, p_to)
      from (select distinct u as c from unnest(p_countries) u) x order by x.c;
end $$;
revoke all on function app.report_figures_api(uuid[], date, date) from public;
grant execute on function app.report_figures_api(uuid[], date, date) to app_api;

-- Four standard rows for one country in one transaction (call 3): the same period rules as periodRange in
-- packages/shared/src/reporting.ts, with p_today the country's local date.
create function app.report_refresh(p_country uuid, p_today date) returns void
language plpgsql security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  k record;
begin
  if not exists (select 1 from public.countries c where c.id = p_country) then
    raise exception 'country % not found', p_country using errcode = 'P0002';
  end if;
  perform pg_advisory_xact_lock(hashtext('report_refresh:' || p_country::text));
  for k in
    select * from (values
      ('month', date_trunc('month', p_today)::date),
      ('d30', p_today - 29),
      ('quarter', date_trunc('quarter', p_today)::date),
      ('year', date_trunc('year', p_today)::date)) v (kind, f)
  loop
    insert into public.report_snapshots (country_id, period_kind, period_from, period_to, calc_version, figures, as_of)
    values (p_country, k.kind, k.f, p_today, app.report_calc_version(), app.report_figures_internal(p_country, k.f, p_today), now());
  end loop;
end $$;
revoke all on function app.report_refresh(uuid, date) from public;
grant execute on function app.report_refresh(uuid, date) to app_worker;

-- No lost refreshes: a run records its start, and `end` says whether anything was marked dirty since.
create function app.report_mark_dirty() returns void
language sql security definer
set search_path = pg_catalog, pg_temp
as $$ update public.report_refresh_state set dirty_at = clock_timestamp() where id $$;
revoke all on function app.report_mark_dirty() from public;
grant execute on function app.report_mark_dirty() to app_api, app_worker;

create function app.report_refresh_begin() returns void
language sql security definer
set search_path = pg_catalog, pg_temp
as $$ update public.report_refresh_state set last_started_at = clock_timestamp() where id $$;
revoke all on function app.report_refresh_begin() from public;
grant execute on function app.report_refresh_begin() to app_worker;

create function app.report_refresh_end(p_error text) returns boolean
language sql security definer
set search_path = pg_catalog, pg_temp
as $$
  update public.report_refresh_state
     set last_finished_at = clock_timestamp(), last_error = p_error
   where id
  returning dirty_at is not null and (last_started_at is null or dirty_at > last_started_at)
$$;
revoke all on function app.report_refresh_end(text) from public;
grant execute on function app.report_refresh_end(text) to app_worker;

-- Snapshot versions are kept 24 hours (call 10a), the latest of each (country, period) always. An export's report_data is
-- emptied once its file has expired: 7 days after it finished, or 7 days after it was requested if it never did (call 12).
create function app.report_prune() returns table (snapshots_pruned integer, exports_purged integer)
language plpgsql security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_snap integer;
  v_exp integer;
begin
  delete from public.report_snapshots s
   where s.as_of < now() - interval '24 hours'
     and s.version <> (select max(l.version) from public.report_snapshots l where l.country_id = s.country_id and l.period_kind = s.period_kind);
  get diagnostics v_snap = row_count;
  update public.report_exports x set report_data = null
   where x.report_data is not null and coalesce(x.expires_at, x.created_at + interval '7 days') < now();
  get diagnostics v_exp = row_count;
  return query select v_snap, v_exp;
end $$;
revoke all on function app.report_prune() from public;
grant execute on function app.report_prune() to app_worker;

-- ---- export jobs (call 14, 16): the worker has no table access
-- The only ways to set job_id. The API's: the requester on their own queued row (the request transaction); no session user
-- refuses. The worker's: any queued row. Both stamp last_attempt_at, which the sweeper reads as the time of the last send.
create function app.report_export_set_job(p_id uuid, p_job_id uuid) returns boolean
language plpgsql security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_user uuid := app.setting_uuid('app.user_id');
begin
  if v_user is null then
    return false;
  end if;
  update public.report_exports x set job_id = p_job_id, last_attempt_at = clock_timestamp()
   where x.id = p_id and x.status = 'queued' and x.requested_by = v_user;
  return found;
end $$;
revoke all on function app.report_export_set_job(uuid, uuid) from public;
grant execute on function app.report_export_set_job(uuid, uuid) to app_api;

create function app.report_export_set_job_worker(p_id uuid, p_job_id uuid) returns boolean
language plpgsql security definer
set search_path = pg_catalog, pg_temp
as $$
begin
  update public.report_exports x set job_id = p_job_id, last_attempt_at = clock_timestamp()
   where x.id = p_id and x.status = 'queued';
  return found;
end $$;
revoke all on function app.report_export_set_job_worker(uuid, uuid) from public;
grant execute on function app.report_export_set_job_worker(uuid, uuid) to app_worker;

-- One atomic claim: a queued row, or a running row whose heartbeat is older than 90 seconds. No row means another attempt
-- is alive or the job is finished.
create function app.report_export_claim(p_id uuid)
returns table (attempt integer, kind text, lang text, display_time_zone text, params jsonb, report_data jsonb, file_name text,
               country_ids uuid[], requested_by uuid, schema_version integer, calc_version integer, data_as_of timestamptz, resolved_periods jsonb)
language sql security definer
set search_path = pg_catalog, pg_temp
as $$
  update public.report_exports x
     set status = 'running', attempt_count = x.attempt_count + 1, last_attempt_at = clock_timestamp(), heartbeat_at = clock_timestamp(),
         started_at = coalesce(x.started_at, clock_timestamp())
   where x.id = p_id and (x.status = 'queued' or (x.status = 'running' and x.heartbeat_at < clock_timestamp() - interval '90 seconds'))
  returning x.attempt_count, x.kind, x.lang, x.display_time_zone, x.params, x.report_data, x.file_name, x.country_ids, x.requested_by,
            x.schema_version, x.calc_version, x.data_as_of, x.resolved_periods
$$;
revoke all on function app.report_export_claim(uuid) from public;
grant execute on function app.report_export_claim(uuid) to app_worker;

-- A failed attempt gives the job back so the retry claims it at once. Only the current attempt can.
create function app.report_export_release(p_id uuid, p_attempt integer) returns boolean
language plpgsql security definer
set search_path = pg_catalog, pg_temp
as $$
begin
  update public.report_exports x set status = 'queued', heartbeat_at = null
   where x.id = p_id and x.status = 'running' and x.attempt_count = p_attempt;
  return found;
end $$;
revoke all on function app.report_export_release(uuid, integer) from public;
grant execute on function app.report_export_release(uuid, integer) to app_worker;

create function app.report_export_heartbeat(p_id uuid, p_attempt integer) returns boolean
language plpgsql security definer
set search_path = pg_catalog, pg_temp
as $$
begin
  update public.report_exports x set heartbeat_at = clock_timestamp()
   where x.id = p_id and x.status = 'running' and x.attempt_count = p_attempt;
  return found;
end $$;
revoke all on function app.report_export_heartbeat(uuid, integer) from public;
grant execute on function app.report_export_heartbeat(uuid, integer) to app_worker;

-- Only the current attempt finishes a job: running -> done | failed. The sweeper may fail a queued row, passing its current
-- attempt count. Anything else returns false and changes nothing.
create function app.report_export_finish(p_id uuid, p_attempt integer, p_status text, p_s3_key text, p_size integer, p_error text, p_error_params jsonb)
returns boolean
language plpgsql security definer
set search_path = pg_catalog, pg_temp
as $$
begin
  if p_status not in ('done', 'failed') then
    raise exception 'finish status must be done or failed, not %', p_status using errcode = '22023';
  end if;
  update public.report_exports x
     set status = p_status, s3_key = p_s3_key, size_bytes = p_size, error = p_error, error_params = p_error_params,
         finished_at = clock_timestamp(),
         expires_at = case when p_status = 'done' then clock_timestamp() + interval '7 days' else x.expires_at end
   where x.id = p_id and x.attempt_count = p_attempt
     and (x.status = 'running' or (x.status = 'queued' and p_status = 'failed'));
  return found;
end $$;
revoke all on function app.report_export_finish(uuid, integer, text, text, integer, text, jsonb) from public;
grant execute on function app.report_export_finish(uuid, integer, text, text, integer, text, jsonb) to app_worker;

-- The lifecycle check (call 14): lock first (the country's name, in the export's language), then the permission in every
-- country of the export. A locked country blocks the whole export.
create function app.report_export_guard(p_id uuid) returns table (ok boolean, error text, params jsonb)
language plpgsql security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  x public.report_exports;
  c record;
begin
  select * into x from public.report_exports e where e.id = p_id;
  if not found then
    return query select false, 'export_not_found'::text, '{}'::jsonb;
    return;
  end if;
  for c in select co.id, co.name_en, co.name_ar, co.locked_at from public.countries co where co.id = any (x.country_ids) order by co.code loop
    if c.locked_at is not null then
      return query select false, 'country_locked'::text, jsonb_build_object('countryName', case when x.lang = 'ar' then c.name_ar else c.name_en end);
      return;
    end if;
  end loop;
  for c in select co.id, co.name_en, co.name_ar from public.countries co where co.id = any (x.country_ids) order by co.code loop
    if not exists (select 1 from unnest(x.required_any) rp where app.staff_has_permission(x.requested_by, c.id, rp)) then
      return query select false, 'permission_revoked'::text, jsonb_build_object('countryName', case when x.lang = 'ar' then c.name_ar else c.name_en end);
      return;
    end if;
  end loop;
  return query select true, null::text, '{}'::jsonb;
end $$;
revoke all on function app.report_export_guard(uuid) from public;
grant execute on function app.report_export_guard(uuid) to app_worker;

-- Rows that are really stuck, judged by last activity (call 16). The worker does the sending and calls release or finish.
--   running, heartbeat older than 3 min: requeue (fewer than 3 attempts) or fail
--   queued for more than 60 min: fail
--   queued, no job id, idle for 2 min: resend
--   queued, idle for 10 min: check_job (the worker asks pg-boss whether the job still exists)
-- Idle is the time since last_attempt_at (stamped by every claim and every send), else since creation.
create function app.report_export_sweep_list() returns table (id uuid, action text, status text, attempt_count integer, job_id uuid)
language sql stable security definer
set search_path = pg_catalog, pg_temp
as $$
  select x.id,
         case when x.status = 'running' then (case when x.attempt_count < 3 then 'requeue' else 'fail' end)
              when x.created_at < now() - interval '60 minutes' then 'fail'
              when x.job_id is null then 'resend'
              else 'check_job' end,
         x.status, x.attempt_count, x.job_id
    from public.report_exports x
   where (x.status = 'running' and x.heartbeat_at < now() - interval '3 minutes')
      or (x.status = 'queued' and (x.created_at < now() - interval '60 minutes'
          or (x.job_id is null and coalesce(x.last_attempt_at, x.created_at) < now() - interval '2 minutes')
          or coalesce(x.last_attempt_at, x.created_at) < now() - interval '10 minutes'))
   order by x.created_at, x.id
$$;
revoke all on function app.report_export_sweep_list() from public;
grant execute on function app.report_export_sweep_list() to app_worker;
