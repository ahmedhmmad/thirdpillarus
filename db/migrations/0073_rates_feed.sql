-- The daily rates feed (Phase 4c, Task 10): the worker proposes the day's FX and metal rates; Finance confirms them as usual.
-- Only app.propose_feed_rate writes: the worker has no grant on rates. It adds a global 'feed'/'proposed' row, and only when no row of
-- any source exists for that date and currency, so a second run (or a manual entry made first) is left alone.
create policy owner_insert on rates for insert to app_owner with check (true);

create function app.propose_feed_rate(p_date date, p_currency char(3), p_usd numeric) returns boolean
language plpgsql security definer
set search_path = pg_catalog
as $$
declare n int;
begin
  if p_currency not in ('EGP', 'ILS', 'JOD', 'XAU', 'XAG') then
    raise exception 'the feed does not propose %', p_currency using errcode = '22023';
  end if;
  if p_usd is null or p_usd <= 0 then
    raise exception 'a rate must be greater than zero' using errcode = '22023';
  end if;
  if exists (select 1 from public.rates where rate_date = p_date and currency = p_currency) then
    return false;
  end if;
  insert into public.rates (rate_date, currency, country_id, usd_per_unit, source, status)
  values (p_date, p_currency, null, p_usd, 'feed', 'proposed')
  on conflict do nothing;
  get diagnostics n = row_count;
  return n > 0;
end $$;
revoke all on function app.propose_feed_rate(date, char, numeric) from public;
grant execute on function app.propose_feed_rate(date, char, numeric) to app_worker;
