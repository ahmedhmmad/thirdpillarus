-- Rate confirmation is enforced by the database: app_api can no longer confirm single rows
-- (app.confirm_rate is revoked) and goes through app.confirm_day, which validates the whole
-- effective day for one scope (range per metal, gold+silver pair, ratio band, >10% day-over-day
-- change) and audits every acknowledged reason, all in the caller's transaction.
-- Violations raise SQLSTATE 'BR422' with message '<code>: <text>'; the API maps them to 422.
revoke execute on function app.confirm_rate(uuid) from app_api;

create function app.confirm_day(p_date date, p_country uuid, p_reasons jsonb)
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
revoke all on function app.confirm_day(date, uuid, jsonb) from public;
grant execute on function app.confirm_day(date, uuid, jsonb) to app_api;
