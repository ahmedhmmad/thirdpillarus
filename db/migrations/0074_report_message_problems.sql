-- Dashboard row "Call needed - messages off" (Phase 4c, Task 11): attention.messageProblems counts households with an open
-- message_problem review item. Redefines app.report_figures_internal from 0044 (no later migration redefines it) with that one addition.
-- Snapshots already stored lack the key; the next refresh writes it. Grants are kept by create or replace.

create or replace function app.report_figures_internal(p_country uuid, p_from date, p_to date) returns jsonb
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
    'messageProblems', (select count(distinct r.household_id) from public.review_items r
                         where r.country_id = p_country and r.status = 'open' and r.kind = 'message_problem'),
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
