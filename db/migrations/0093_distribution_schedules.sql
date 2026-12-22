-- The distribution schedule of a program in one country (plan 2026-12-22, Task 4). A nightly job creates each distribution as Pending;
-- it never sets one to Scheduled, so it never queues a message. Frequency, amount and months are the program's settings (0092).
--   * One run row per schedule and month: a rerun, or a changed day of the month, cannot create the same distribution twice.
--   * Only approved families with an active enrollment are added, under the same rules as listing by hand (RecipientsService.refusal).
--   * When nothing can be created (program inactive, location closed, no amount) the Country Managers and System Admins are told once why.
-- Recovery: add-only. To undo: drop the functions and both tables, the owner_read policy on program_fit_decisions, the five owner_schedule policies, and restore the notification kinds.

create table distribution_schedules (
  id uuid primary key default gen_random_uuid(),
  program_id uuid not null references programs (id),
  country_id uuid not null references countries (id),
  active boolean not null default true,
  first_month smallint not null default 1 check (first_month between 1 and 12),
  -- a day a month does not have (31 in April) is its last day
  day smallint not null default 1 check (day between 1 and 31),
  -- a one-time program's date
  on_date date,
  start_time time,
  end_time time,
  location_id uuid not null,
  fund_rule text not null check (fund_rule in ('zakat_and_sadaqah', 'zakat_only', 'sadaqah_only')),
  late_days smallint not null default 0 check (late_days between 0 and 90),
  days_before smallint not null default 7 check (days_before between 1 and 60),
  add_families boolean not null default true,
  -- the language the distributions are named in: that of the person who saved the schedule
  title_lang text not null default 'en' check (title_lang in ('en', 'ar')),
  updated_at timestamptz not null default now(),
  created_by uuid default app.setting_uuid('app.user_id'),
  created_at timestamptz not null default now(),
  unique (program_id, country_id),
  check (start_time is null or end_time is null or end_time > start_time),
  foreign key (program_id, country_id) references program_countries (program_id, country_id),
  foreign key (location_id, country_id) references locations (id, country_id)
);

create table distribution_schedule_runs (
  schedule_id uuid not null references distribution_schedules (id),
  -- the first day of the distribution's month
  period date not null check (extract(day from period) = 1),
  country_id uuid not null references countries (id),
  date date not null,
  -- set when the distribution was created; until then `blocked` says why not, and the next night tries again
  distribution_id uuid references distributions (id),
  blocked text check (blocked in ('program_inactive', 'location_closed', 'no_amount')),
  created_at timestamptz not null default now(),
  primary key (schedule_id, period),
  check ((distribution_id is null) = (blocked is not null))
);

alter table distribution_schedules enable row level security;
alter table distribution_schedules force row level security;
create policy country_scope on distribution_schedules for all to app_api
  using (country_id = any (((select app.staff_country_ids())::uuid[])))
  with check (country_id = any (((select app.staff_country_ids())::uuid[])));
create policy owner_all on distribution_schedules for all to app_owner using (true) with check (true);
alter table distribution_schedule_runs enable row level security;
alter table distribution_schedule_runs force row level security;
create policy country_scope on distribution_schedule_runs for select to app_api
  using (country_id = any (((select app.staff_country_ids())::uuid[])));
create policy owner_all on distribution_schedule_runs for all to app_owner using (true) with check (true);
revoke all on distribution_schedules, distribution_schedule_runs from public, app_worker, app_hooks, app_migrator, app_public;
grant select, insert, update on distribution_schedules to app_api;
grant select on distribution_schedule_runs to app_api;
select app.attach_audit('distribution_schedules');

-- What the definer below reads: the children chosen in Program fit.
create policy owner_read on program_fit_decisions for select to app_owner using (true);
-- What it writes (distributions, its item, station, funder and recipients).
create policy owner_schedule on distributions for insert to app_owner with check (status = 'pending');
create policy owner_schedule on distribution_items for insert to app_owner with check (true);
create policy owner_schedule on distribution_stations for insert to app_owner with check (true);
create policy owner_schedule on distribution_funding for insert to app_owner with check (true);
create policy owner_schedule on distribution_recipients for insert to app_owner with check (status = 'waiting' and via = 'listed');

alter table staff_notifications drop constraint staff_notifications_kind_check;
alter table staff_notifications add constraint staff_notifications_kind_check
  check (kind in ('zakat_changes', 'override_added', 'export_threshold', 'schedule_created', 'schedule_blocked'));

-- The schedules the nightly job looks at, with today's date in each country. A locked country is left out: nobody can work there.
create function app.schedules_active(p_now timestamptz default now())
returns table (id uuid, today text, frequency text, first_month smallint, day smallint, on_date text, start_month smallint, end_month smallint,
               days_before smallint, program_name text, title_lang text)
language sql stable security definer
set search_path = pg_catalog
as $$
  select s.id, to_char((p_now at time zone c.time_zone)::date, 'YYYY-MM-DD'), pc.frequency, s.first_month, s.day, to_char(s.on_date, 'YYYY-MM-DD'),
         pc.start_month, pc.end_month, s.days_before, case when s.title_lang = 'ar' then p.name_ar else p.name_en end, s.title_lang
  from public.distribution_schedules s
  join public.program_countries pc on pc.program_id = s.program_id and pc.country_id = s.country_id
  join public.programs p on p.id = s.program_id
  join public.countries c on c.id = s.country_id
  where s.active and c.locked_at is null
  order by s.id
$$;
revoke all on function app.schedules_active(timestamptz) from public;
grant execute on function app.schedules_active(timestamptz) to app_worker;

-- Creates the distribution of one schedule and date, once per month. Returns 'created', 'blocked' (staff are told once) or 'done'.
create function app.schedule_run(p_schedule uuid, p_date date, p_title text) returns text
language plpgsql security definer
set search_path = pg_catalog
as $$
declare
  s record;
  r record;
  v_period date := date_trunc('month', p_date)::date;
  v_blocked text;
  v_dist uuid;
  v_n int;
  v_ref text;
  v_rows int := 0;
  v_added int := 0;
  v_left int := 0;
  v_day_start timestamptz;
begin
  -- the row lock makes two jobs at once run one after the other
  select x.*, pc.frequency, pc.amount_minor, pc.currency, p.active as program_active, p.aid_unit, p.aid_kind, p.choose_children, p.name_en,
         c.code as country_code, c.time_zone, l.active as location_active
    into s
    from public.distribution_schedules x
    join public.program_countries pc on pc.program_id = x.program_id and pc.country_id = x.country_id
    join public.programs p on p.id = x.program_id
    join public.countries c on c.id = x.country_id
    join public.locations l on l.id = x.location_id
   where x.id = p_schedule and x.active and c.locked_at is null
     for update of x;
  if not found then
    return 'done';
  end if;
  select * into r from public.distribution_schedule_runs q where q.schedule_id = p_schedule and q.period = v_period;
  if found and r.distribution_id is not null then
    return 'done';
  end if;

  v_blocked := case when not s.program_active then 'program_inactive' when not s.location_active then 'location_closed' when s.amount_minor is null then 'no_amount' end;
  if v_blocked is not null then
    if r.schedule_id is null or r.blocked is distinct from v_blocked then
      insert into public.distribution_schedule_runs (schedule_id, period, country_id, date, blocked) values (p_schedule, v_period, s.country_id, p_date, v_blocked)
      on conflict (schedule_id, period) do update set date = excluded.date, blocked = excluded.blocked;
      perform app.notify_schedule(s.country_id, 'schedule_blocked', jsonb_build_object('programId', s.program_id, 'date', p_date, 'reason', v_blocked));
    end if;
    return 'blocked';
  end if;

  insert into public.distribution_ref_counters as c (country_id, next) values (s.country_id, 2)
  on conflict (country_id) do update set next = c.next + 1
  returning c.next - 1 into v_n;
  v_ref := 'DST-' || s.country_code || '-' || lpad(v_n::text, 4, '0');
  insert into public.distributions (country_id, ref_code, program_id, title, status, date, start_time, end_time, late_until, location_id, fund_rule, funding_source, unit, currency, created_by)
  values (s.country_id, v_ref, s.program_id, p_title, 'pending', p_date, s.start_time, s.end_time,
          case when s.late_days > 0 then p_date + s.late_days end, s.location_id, s.fund_rule, 'pool', s.aid_unit, s.currency, null)
  returning id into v_dist;
  insert into public.distribution_items (distribution_id, kind, amount_minor, item)
  values (v_dist, s.aid_kind, s.amount_minor, case when s.aid_kind = 'other_aid' then s.name_en end);

  if s.add_families then
    v_day_start := p_date::timestamp at time zone s.time_zone;
    -- The families: approved, with an active enrollment in this program and country. The person the aid is for is the head, or each child:
    -- the child the enrollment names, the children chosen in Program fit, or (when the program does not choose) every child.
    -- `fits`: under 18 on the day, unless staff named the person on the enrollment. A child with no date of birth, or one who has
    -- turned 18, is not listed; the family then counts as left out, so staff look at it instead of the child going missing.
    with fam as (
      select e.household_id, array_agg(e.person_id) filter (where e.person_id is not null) as named, bool_or(e.person_id is null) as whole
      from public.enrollments e
      join public.households h on h.id = e.household_id
      where e.program_id = s.program_id and e.country_id = s.country_id and e.status = 'active' and h.status in ('active', 'active_imported')
      group by e.household_id
    ), who as (
      select f.household_id, hd.id as person_id, true as fits
      from fam f
      left join lateral (select q.id from public.persons q where q.household_id = f.household_id and q.role_in_household = 'head' and not q.deceased
                          order by q.created_at, q.id limit 1) hd on true
      where s.aid_unit = 'household'
      union all
      select f.household_id, q.id, q.id = any (coalesce(f.named, '{}')) or coalesce(q.dob > (p_date - interval '18 years')::date, false)
      from fam f
      join public.persons q on q.household_id = f.household_id and not q.deceased
      where s.aid_unit = 'person' and (
        q.id = any (coalesce(f.named, '{}'))
        or (f.whole and case when s.choose_children
              then exists (select 1 from public.program_fit_decisions d where d.household_id = f.household_id and d.program_id = s.program_id and q.id = any (d.child_person_ids))
              else q.role_in_household in ('child', 'other_child') and (q.dob is null or q.dob > (p_date - interval '18 years')::date) end))
    ), ok as (
      select w.household_id, w.person_id
      from who w
      where w.fits and (s.fund_rule <> 'zakat_only' or exists (
        select 1 from public.zakat_eligibility_determinations z
        where z.person_id = w.person_id and z.country_id = s.country_id and z.status = 'eligible'
          and z.valid_from <= v_day_start and (z.valid_to is null or z.valid_to > v_day_start)))
    ), ins as (
      insert into public.distribution_recipients (country_id, distribution_id, household_id, person_id, station_id, via, added_by)
      select s.country_id, v_dist, o.household_id, case when s.aid_unit = 'person' then o.person_id end, null, 'listed', null from ok o
      returning household_id
    )
    select (select count(*) from ins), (select count(distinct household_id) from ins),
           (select count(*) from fam f where not exists (select 1 from ok o where o.household_id = f.household_id)
              or exists (select 1 from who w where w.household_id = f.household_id and not exists (select 1 from ok o where o.household_id = w.household_id and o.person_id is not distinct from w.person_id)))
      into v_rows, v_added, v_left;
    update public.distributions set recipients_total = v_rows where id = v_dist;
  end if;

  insert into public.distribution_schedule_runs (schedule_id, period, country_id, date, distribution_id) values (p_schedule, v_period, s.country_id, p_date, v_dist)
  on conflict (schedule_id, period) do update set date = excluded.date, distribution_id = excluded.distribution_id, blocked = null;
  -- count: families listed. leftOut: enrolled families where nobody, or not every child, could be listed (no zakat eligibility on a
  -- Zakat only distribution, no child to pay, a child without a date of birth or now 18)
  perform app.notify_schedule(s.country_id, 'schedule_created',
    jsonb_build_object('programId', s.program_id, 'distributionId', v_dist, 'date', p_date, 'count', v_added, 'leftOut', v_left));
  return 'created';
end $$;

-- To the country's Country Managers and System Admins (or a granted approve_overrides), as app.notify_override_added. Ids and counts only.
create function app.notify_schedule(p_country uuid, p_kind text, p_payload jsonb) returns void
language sql security definer
set search_path = pg_catalog
as $$
  insert into public.staff_notifications (user_id, country_id, kind, payload)
  select u.id, p_country, p_kind, p_payload
  from public.users u
  where u.deactivated_at is null
    and (exists (select 1 from public.user_country_roles cr where cr.user_id = u.id and cr.country_id = p_country and cr.role in ('country_manager', 'system_admin'))
      or exists (select 1 from public.user_permission_overrides o where o.user_id = u.id and o.country_id = p_country and o.permission = 'approve_overrides' and o.effect = 'grant'))
    and not exists (select 1 from public.user_permission_overrides o where o.user_id = u.id and o.country_id = p_country and o.permission = 'approve_overrides' and o.effect = 'revoke')
$$;
revoke all on function app.notify_schedule(uuid, text, jsonb) from public;
revoke all on function app.schedule_run(uuid, date, text) from public;
grant execute on function app.schedule_run(uuid, date, text) to app_worker;
