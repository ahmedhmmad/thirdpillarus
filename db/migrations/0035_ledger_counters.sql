-- Ledger page reads (Phase 3a, Task 9; ruling R22 numbers it 0035).
--
-- 1. app.ledger_counters(p_country): the four counters of the Wakalah & held zakat page (plan call 14), one definer query
--    the API caches per country for 5 minutes instead of a summary table. Country-level aggregates only, no names, so
--    Finance (who does not hold `records`) may read them. The caller's session must hold the country (42501 otherwise).
--      active_wakalahs      wakalahs not revoked and in force today (the country's time zone)
--      expiring_30_days     of those, the ones whose valid_until is within the next 30 days (today included)
--      missing_needed       persons (not deceased) of an active household whose current zakat determination is eligible,
--                           with no wakalah in force today and none signed to start later (unrevoked, valid_from after today)
--      held                 open held balances summed per currency, as [{currency, minor}] with minor a decimal string
--                           (jsonb numbers would lose precision in JavaScript); currencies summing to zero are left out
--
-- 2. app.person_ids_by_name(p_country, p_q): app.household_ids_by_name (0026, plan fixed in 0029) returning the matching
--    persons instead of their households, for the ledger holders search. Same match rule (every word of the normalized
--    query matches a whole word of the name through persons_name_search), same pinned settings, same scope check.

create function app.ledger_counters(p_country uuid)
returns table (active_wakalahs integer, expiring_30_days integer, missing_needed integer, held jsonb)
language plpgsql stable security definer
set search_path = pg_catalog
as $$
declare
  v_today date;
begin
  if p_country is null or not (p_country = any (app.staff_country_ids())) then
    raise exception 'country % is not in your countries', p_country using errcode = '42501';
  end if;
  select (now() at time zone c.time_zone)::date into v_today from public.countries c where c.id = p_country;

  return query
  with active as (
    select w.person_id, w.valid_until
      from public.wakalah_authorizations w
     where w.country_id = p_country and w.revoked_at is null
       and w.valid_from <= v_today and (w.valid_until is null or w.valid_until >= v_today)
  )
  select
    (select count(*) from active)::integer,
    (select count(*) from active a where a.valid_until is not null and a.valid_until <= v_today + 30)::integer,
    (select count(*)
       from public.persons p
       join public.households h on h.id = p.household_id
      where p.country_id = p_country and not p.deceased and h.status in ('active', 'active_imported')
        and (select d.status = 'eligible' and (d.valid_to is null or d.valid_to > now())
               from public.zakat_eligibility_determinations d
              where d.person_id = p.id
              order by d.valid_from desc, d.created_at desc, d.id limit 1)
        and not exists (select 1 from active a where a.person_id = p.id)
        -- a wakalah already signed that starts later is not missing either
        and not exists (select 1 from public.wakalah_authorizations f
                         where f.person_id = p.id and f.country_id = p_country and f.revoked_at is null
                           and f.valid_from > v_today and (f.valid_until is null or f.valid_until >= f.valid_from)))::integer,
    coalesce((
      select jsonb_agg(jsonb_build_object('currency', x.currency, 'minor', x.minor::text) order by x.currency)
        from (select trim(a.currency) as currency, sum(a.balance_minor) as minor
                from public.ledger_accounts a
               where a.country_id = p_country and a.kind = 'held' and a.closed_at is null
               group by a.currency
              having sum(a.balance_minor) <> 0) x), '[]'::jsonb);
end $$;
revoke all on function app.ledger_counters(uuid) from public;
grant execute on function app.ledger_counters(uuid) to app_api;

-- As in 0026: load pg_trgm's library first, so pg_trgm.strict_word_similarity_threshold is a real, user-settable parameter
-- for a non-superuser migrator (otherwise "permission denied to set parameter").
select public.show_trgm('a');

create function app.person_ids_by_name(p_country uuid, p_q text) returns setof uuid
language plpgsql stable security definer
set search_path = pg_catalog
set pg_trgm.strict_word_similarity_threshold = 0.5
set cpu_operator_cost = 0.25
set enable_seqscan = off
rows 50
as $$
declare
  w text[] := array(select x from unnest(regexp_split_to_array(app.normalize_name(p_q), '[^[:alnum:]]+')) as x where char_length(x) >= 2);
  n integer := least(coalesce(array_length(w, 1), 0), 6);
  conds text;
begin
  if n = 0 or p_country is null or not (p_country = any (app.staff_country_ids())) then
    return;
  end if;
  select string_agg(format('p.name_search operator(public.%%>>) $2[%s]', i), ' and ') into conds from generate_series(1, n) i;
  return query execute 'select p.id from public.persons p where p.country_id is not distinct from $1 and ' || conds using p_country, w;
end $$;
revoke all on function app.person_ids_by_name(uuid, text) from public;
grant execute on function app.person_ids_by_name(uuid, text) to app_api;

-- 3. A household's assistance history (the Profile's history list) is keyset on (event_date desc, id desc) over every
--    person of the household, reversal rows included; this index serves the keyset and the limit.
create index assistance_events_household on assistance_events (country_id, household_id, event_date desc, id desc);
