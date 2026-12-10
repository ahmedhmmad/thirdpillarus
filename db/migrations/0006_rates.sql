-- Rates: FX (USD per 1 unit of currency) and metals (XAU/XAG: USD per gram of 24k).
-- Rows are immutable: a correction is a new row pointing at the one it supersedes.
create table rates (
  id uuid primary key default gen_random_uuid(),
  rate_date date not null,
  currency char(3) not null check (currency ~ '^[A-Z]{3}$'),
  country_id uuid references countries (id),
  usd_per_unit numeric(20,10) not null check (usd_per_unit > 0),
  source text not null check (source in ('manual', 'feed')),
  status text not null default 'proposed' check (status in ('proposed', 'confirmed')),
  supersedes_id uuid references rates (id),
  reason text,
  created_by uuid default app.setting_uuid('app.user_id'),
  created_at timestamptz not null default now(),
  check (country_id is null or currency in ('XAU', 'XAG'))
);
-- One original per (date, currency, country); NULL country (global) counts as a value.
create unique index rates_original_key on rates (rate_date, currency, country_id) nulls not distinct
  where supersedes_id is null;
-- A row can be superseded only once: corrections form a chain, not a fork.
create unique index rates_supersedes_key on rates (supersedes_id) where supersedes_id is not null;
create index rates_lookup on rates (currency, rate_date desc);

alter table rates enable row level security;
alter table rates force row level security;

-- Global rows (country_id null) readable by any staff session; country rows by that country's staff.
create policy rates_read on rates for select to app_api
  using (country_id is null or country_id = any (((select app.staff_country_ids())::uuid[])));
create policy rates_insert on rates for insert to app_api
  with check (country_id is null or country_id = any (((select app.staff_country_ids())::uuid[])));

grant select, insert on rates to app_api;
revoke all on rates from app_worker, app_hooks, app_migrator, app_public;

-- The definer function runs as app_owner, which FORCE RLS also binds.
create policy owner_read on rates for select to app_owner using (true);
create policy owner_confirm on rates for update to app_owner
  using (status = 'proposed') with check (status = 'confirmed');

-- Belt and braces: whoever the role, the only legal change is proposed -> confirmed.
create function app.rates_guard() returns trigger
language plpgsql
set search_path = pg_catalog
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'rates are immutable' using errcode = '42501';
  end if;
  if old.status <> 'proposed' or new.status <> 'confirmed'
     or (to_jsonb(new) - 'status') is distinct from (to_jsonb(old) - 'status') then
    raise exception 'rates are immutable: only proposed -> confirmed is allowed' using errcode = '42501';
  end if;
  return new;
end $$;
create trigger rates_guard before update or delete on rates
  for each row execute function app.rates_guard();

create function app.confirm_rate(p_id uuid) returns void
language plpgsql security definer
set search_path = pg_catalog
as $$
declare n int;
begin
  update public.rates set status = 'confirmed'
  where id = p_id and status = 'proposed'
    and (country_id is null or country_id = any (app.staff_country_ids()));
  get diagnostics n = row_count;
  if n = 0 then
    raise exception 'rate % is not a proposed rate you can confirm', p_id using errcode = 'P0002';
  end if;
end $$;
revoke all on function app.confirm_rate(uuid) from public;
grant execute on function app.confirm_rate(uuid) to app_api;

select app.attach_audit('rates');
