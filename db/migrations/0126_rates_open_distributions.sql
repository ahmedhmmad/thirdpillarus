-- A confirmed currency rate that changes what an OPEN distribution is valued at needs Finance's agreement (owner, 2027-01-01).
-- A handover is valued at the latest confirmed rate on or before its distribution's date. Once saved it keeps that value, so a change
-- while the distribution is open gives its later handovers another rate than its earlier ones. Metals never value a handover.
-- Open: scheduled, and its date has come (late handovers and phones may still add to it until it is closed).
-- app_api cannot call this: it reads every country, as a currency rate is for all of them. app.confirm_day shows reference codes only.
create function app.rate_open_distributions(p_date date)
returns table (ref_code text, currency text, handovers integer)
language sql stable security definer
set search_path = pg_catalog
as $$
  select d.ref_code, trim(d.currency), d.recipients_collected
  from public.distributions d
  join public.countries c on c.id = d.country_id
  join public.rates n on n.currency = d.currency and n.rate_date = p_date and n.country_id is null and n.status = 'proposed'
   and not exists (select 1 from public.rates s where s.supersedes_id = n.id)
  cross join lateral (
    select o.rate_date, o.usd_per_unit from public.rates o
    where o.currency = d.currency and o.country_id is null and o.status = 'confirmed' and o.rate_date <= d.date
      and not exists (select 1 from public.rates s where s.supersedes_id = o.id and s.status = 'confirmed')
    order by o.rate_date desc, o.created_at desc limit 1) used
  where d.status = 'scheduled' and d.date <= (now() at time zone c.time_zone)::date
    and p_date <= d.date and used.rate_date <= p_date
    and used.usd_per_unit <> n.usd_per_unit
  order by d.ref_code
$$;
revoke all on function app.rate_open_distributions(date) from public;

-- app.confirm_day as in 0014, plus step 5: reasons key "distributions" must repeat the reference codes it named (so an agreement never
-- covers a distribution that was not shown). It is audited with the other reasons.
create or replace function app.confirm_day(p_date date, p_country uuid, p_reasons jsonb)
returns void
language plpgsql security definer
set search_path = pg_catalog
as $$
declare
  r record;
  prev record;
  rng text;
  v_min numeric;
  v_max numeric;
  v_gold numeric;
  v_silver numeric;
  v_settings jsonb;
  v_key text;
  v_reason text;
  v_used jsonb := '{}'::jsonb;
  v_proposed int;
  n int;
  v_refs text;
  v_currencies text;
  v_handovers bigint;
begin
  if p_country is not null and not (p_country = any (app.staff_country_ids())) then
    raise exception 'forbidden: no access to that country' using errcode = '42501';
  end if;
  p_reasons := coalesce(p_reasons, '{}'::jsonb);
  if jsonb_typeof(p_reasons) <> 'object' then
    raise exception 'invalid_reasons: reasons must be an object' using errcode = 'BR422';
  end if;

  select count(*) into v_proposed from (select x.id, trim(x.currency) as currency, x.usd_per_unit as usd, x.status, x.created_at
     from public.rates x
     where x.rate_date = p_date and x.country_id is not distinct from p_country
       and not exists (select 1 from public.rates s where s.supersedes_id = x.id)) e where e.status = 'proposed';
  if v_proposed = 0 then
    return;
  end if;

  -- 1. Plausible range per metal.
  if p_country is not null then
    select settings into v_settings from public.countries where id = p_country;
  end if;
  for r in select * from (select x.id, trim(x.currency) as currency, x.usd_per_unit as usd, x.status, x.created_at
     from public.rates x
     where x.rate_date = p_date and x.country_id is not distinct from p_country
       and not exists (select 1 from public.rates s where s.supersedes_id = x.id)) e where e.currency in ('XAU', 'XAG') order by e.created_at loop
    rng := case when r.currency = 'XAU' then 'gold' else 'silver' end;
    v_min := case when v_settings #>> array['rates', rng, 'min'] ~ '^\d+(\.\d+)?$'
                  then (v_settings #>> array['rates', rng, 'min'])::numeric
                  else case when r.currency = 'XAU' then 20 else 0.2 end end;
    v_max := case when v_settings #>> array['rates', rng, 'max'] ~ '^\d+(\.\d+)?$'
                  then (v_settings #>> array['rates', rng, 'max'])::numeric
                  else case when r.currency = 'XAU' then 500 else 10 end end;
    if r.usd < v_min or r.usd > v_max then
      raise exception 'out_of_range: % % USD/g is outside the plausible range %-%', r.currency, r.usd::text, v_min::text, v_max::text
        using errcode = 'BR422';
    end if;
    if r.currency = 'XAU' then v_gold := r.usd; else v_silver := r.usd; end if;
  end loop;

  -- 2. Gold and silver must arrive together.
  if (v_gold is not null) <> (v_silver is not null) then
    raise exception 'metal_missing: Only % is present; % is also required',
      case when v_gold is not null then 'gold' else 'silver' end,
      case when v_gold is not null then 'silver' else 'gold' end using errcode = 'BR422';
  end if;
  -- 3. Gold/silver ratio: outside 30..150 blocked; 30..50 and 110..150 need a reason (key "ratio").
  if v_gold is not null then
    if v_gold < 30 * v_silver or v_gold > 150 * v_silver then
      raise exception 'ratio_blocked: Gold/silver ratio % is implausible', round(v_gold / v_silver, 1)::text using errcode = 'BR422';
    end if;
    if v_gold < 50 * v_silver or v_gold > 110 * v_silver then
      v_reason := nullif(btrim(p_reasons ->> 'ratio'), '');
      if v_reason is null then
        raise exception 'ratio_warning: Gold/silver ratio % is unusual; a reason (key "ratio") is required', round(v_gold / v_silver, 1)::text
          using errcode = 'BR422';
      end if;
      v_used := v_used || jsonb_build_object('ratio', v_reason);
    end if;
  end if;

  -- 4. Day-over-day change vs the latest earlier confirmed rate of the same scope.
  for r in select * from (select x.id, trim(x.currency) as currency, x.usd_per_unit as usd, x.status, x.created_at
     from public.rates x
     where x.rate_date = p_date and x.country_id is not distinct from p_country
       and not exists (select 1 from public.rates s where s.supersedes_id = x.id)) e where e.status = 'proposed' order by e.created_at loop
    select x.rate_date, x.usd_per_unit into prev from public.rates x
    where trim(x.currency) = r.currency and x.country_id is not distinct from p_country
      and x.rate_date < p_date and x.status = 'confirmed'
      and not exists (select 1 from public.rates s where s.supersedes_id = x.id and s.status = 'confirmed')
    order by x.rate_date desc, x.created_at desc limit 1;
    if found and abs(r.usd - prev.usd_per_unit) > 0.10 * prev.usd_per_unit then
      v_reason := nullif(btrim(p_reasons ->> r.currency), '');
      if v_reason is null then
        raise exception 'large_change: % moved % %% (>10%%) since %; a reason (key "%") is required',
          r.currency, round(abs(r.usd - prev.usd_per_unit) / prev.usd_per_unit * 100, 1)::text, prev.rate_date::text, r.currency
          using errcode = 'BR422';
      end if;
      v_used := v_used || jsonb_build_object(r.currency, v_reason);
    end if;
  end loop;

  -- 5. Open distributions valued at the rate that changes. Currencies have global rows only.
  if p_country is null then
    select string_agg(o.ref_code, ', ' order by o.ref_code), string_agg(distinct o.currency, ', '), sum(o.handovers)
      into v_refs, v_currencies, v_handovers from app.rate_open_distributions(p_date) o;
    if v_refs is not null then
      if (p_reasons ->> 'distributions') is distinct from v_refs then
        raise exception 'open_distributions: The % rate changes for open distributions (%). Finance must agree first: send reasons key "distributions" with these reference codes',
          v_currencies, v_refs
          using errcode = 'BR422', detail = json_build_object('refs', v_refs, 'currencies', v_currencies, 'handovers', v_handovers::text)::text;
      end if;
      v_used := v_used || jsonb_build_object('distributions', v_refs);
    end if;
  end if;

  update public.rates set status = 'confirmed'
  where id in (select e.id from (select x.id, trim(x.currency) as currency, x.usd_per_unit as usd, x.status, x.created_at
     from public.rates x
     where x.rate_date = p_date and x.country_id is not distinct from p_country
       and not exists (select 1 from public.rates s where s.supersedes_id = x.id)) e where e.status = 'proposed') and status = 'proposed';
  get diagnostics n = row_count;
  if n <> v_proposed then
    raise exception 'confirm_day: expected to confirm % rates, confirmed %', v_proposed, n;
  end if;

  for v_key, v_reason in select k, v from jsonb_each_text(v_used) as t(k, v) loop
    perform app.audit_business('rate_confirm_reason', v_reason,
      jsonb_build_object('date', p_date, 'countryId', p_country, 'key', v_key));
  end loop;
end $$;
