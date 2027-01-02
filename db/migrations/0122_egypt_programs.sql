-- What the Egypt programs specification (2026-12-30) needs from programs and distributions. The 19 programs themselves are 0123.
--   * A program is a Draft, Active or Archived. `active` stays (every query reads it) and is kept in step by a trigger.
--   * A name shown to families, when the program's own name would tell an onlooker why the family is helped ("Cancer Patients").
--   * Per country: preset amounts to pick from, the fund source, "monthly or quarterly", and amounts set in US dollars but paid in the
--     country's currency at the rate Finance confirmed. A schedule without a confirmed rate creates nothing and says so.
--   * The cash of one family in a distribution can differ from the distribution's amount.
--   * A partner pays up to an amount OR up to a number of families.
--   * Program suggestions may now read medical answers; only staff with medical access see such a suggestion (a second, restrictive policy).
--   * "Would you rent?" for a displaced family (households.housing.answers.wouldRent, a question of the registration form) reaches the suggestion job.
-- Recovery: add-only. To undo: drop the added columns, triggers, functions and the two restrictive policies, and restore the function
-- bodies of 0061 (public_next_distributions, public_digital_id_at), 0093 (schedules_active, schedule_run) and 0095 (suggestion_households).

-- ---- programs
alter table programs
  add column status text check (status in ('draft', 'active', 'archived')),
  add column public_name_ar text check (length(trim(public_name_ar)) > 0),
  add column public_name_en text check (length(trim(public_name_en)) > 0),
  -- whom staff choose on Confirm: the children under 18 tagged Orphan, or (students) any member of the family, of any age
  add column choose_any_member boolean not null default false,
  add constraint programs_public_name check ((public_name_ar is null) = (public_name_en is null)),
  add constraint programs_any_member check (choose_children or not choose_any_member);

update programs p set status = case when p.active then 'active'
  when exists (select 1 from enrollments e where e.program_id = p.id) then 'archived' else 'draft' end;
alter table programs alter column status set not null;

create function app.program_status_sync() returns trigger
language plpgsql
set search_path = pg_catalog
as $$
begin
  if tg_op = 'INSERT' then
    if new.status is null then new.status := case when new.active then 'active' else 'draft' end; end if;
  elsif new.status is not distinct from old.status and new.active is distinct from old.active then
    new.status := case when new.active then 'active' else 'archived' end;
  end if;
  new.active := new.status = 'active';
  return new;
end $$;
revoke all on function app.program_status_sync() from public;
create trigger programs_status_sync before insert or update on programs
  for each row execute function app.program_status_sync();

-- ---- per country
alter table program_countries drop constraint program_countries_frequency_check;
alter table program_countries add constraint program_countries_frequency_check
  check (frequency in ('one_time', 'monthly', 'quarterly', 'monthly_or_quarterly', 'every_six_months', 'yearly'));
alter table program_countries
  add column amount_options bigint[] check (cardinality(amount_options) between 1 and 12 and array_position(amount_options, null) is null and 0 < all (amount_options)),
  add column fund_rule text not null default 'zakat_and_sadaqah' check (fund_rule in ('zakat_and_sadaqah', 'zakat_only', 'sadaqah_only')),
  -- amounts are set in USD and paid in the country's currency at the confirmed rate
  add column pay_local boolean not null default false,
  drop constraint program_countries_amount,
  add constraint program_countries_amount check ((amount_minor is null and amount_options is null) = (currency is null)),
  add constraint program_countries_pay_local check (not pay_local or currency is null or currency = 'USD');

create policy tmp_0122 on program_countries for update to app_owner using (true) with check (true);
update program_countries pc set fund_rule = s.fund_rule from distribution_schedules s
 where s.program_id = pc.program_id and s.country_id = pc.country_id and s.fund_rule <> pc.fund_rule;
drop policy tmp_0122 on program_countries;

-- ---- the confirmed rate, and a USD amount in local money
-- The same lookup as RatesService.latestConfirmed for a currency (corrections win). No row: Finance has confirmed no rate yet.
create function app.confirmed_rate(p_currency text, p_date date) returns table (usd_per_unit numeric, rate_date date)
language sql stable security definer
set search_path = pg_catalog
as $$
  select r.usd_per_unit, r.rate_date from public.rates r
  where r.currency = p_currency and r.country_id is null and r.rate_date <= p_date and r.status = 'confirmed'
    and not exists (select 1 from public.rates s where s.supersedes_id = r.id and s.status = 'confirmed')
  order by r.rate_date desc, r.created_at desc limit 1
$$;
revoke all on function app.confirmed_rate(text, date) from public;
grant execute on function app.confirmed_rate(text, date) to app_api;

-- Minor units of p_currency for a USD amount in cents, rounded half up to a whole pound (never below one): cash is not paid in piastres.
create function app.local_amount(p_usd_minor bigint, p_currency text, p_usd_per_unit numeric) returns bigint
-- strict: no rate gives no amount (greatest() would skip the null and answer 1)
language sql stable strict
set search_path = pg_catalog
as $$
  select (greatest(1, round(p_usd_minor / 100.0 / p_usd_per_unit)) * (10 ^ c.minor_digits)::bigint)::bigint
  from public.currencies c where c.code = p_currency
$$;
revoke all on function app.local_amount(bigint, text, numeric) from public;
grant execute on function app.local_amount(bigint, text, numeric) to app_api;

-- ---- schedules
-- for a "monthly or quarterly" program: every 3 months, three months' amount at once
alter table distribution_schedules add column quarterly boolean not null default false;
alter table distribution_schedule_runs drop constraint distribution_schedule_runs_blocked_check;
alter table distribution_schedule_runs add constraint distribution_schedule_runs_blocked_check
  check (blocked in ('program_inactive', 'location_closed', 'no_amount', 'no_rate'));

-- Changes one exact piece of a function's current body, and stops the migration when that piece is not there exactly once.
create function app.tmp_0122_patch(p_fn regprocedure, p_old text, p_new text) returns void
language plpgsql
as $$
declare d text := pg_get_functiondef(p_fn);
begin
  if (length(d) - length(replace(d, p_old, ''))) / length(p_old) <> 1 then
    raise exception 'cannot patch %: expected one occurrence of: %', p_fn, p_old;
  end if;
  execute replace(d, p_old, p_new);
end $$;

select app.tmp_0122_patch('app.schedules_active(timestamptz)', $o$'YYYY-MM-DD'), pc.frequency, s.first_month$o$,
  $n$'YYYY-MM-DD'),
         case when pc.frequency <> 'monthly_or_quarterly' then pc.frequency when s.quarterly then 'quarterly' else 'monthly' end, s.first_month$n$);

select app.tmp_0122_patch('app.schedule_run(uuid, date, text)', $o$v_day_start timestamptz;$o$, $n$v_day_start timestamptz;
  v_amount bigint;
  v_currency text;
  v_rate numeric;$n$);
select app.tmp_0122_patch('app.schedule_run(uuid, date, text)', $o$select x.*, pc.frequency, pc.amount_minor, pc.currency,$o$,
  $n$select x.*, pc.frequency, pc.amount_minor, pc.currency, pc.pay_local, c.currency as local_currency,$n$);
-- a program for any member (students) pays the chosen people whatever their age
select app.tmp_0122_patch('app.schedule_run(uuid, date, text)', $o$p.choose_children, p.name_en,$o$, $n$p.choose_children, p.choose_any_member, p.name_en,$n$);
select app.tmp_0122_patch('app.schedule_run(uuid, date, text)', $o$q.id = any (coalesce(f.named, '{}')) or coalesce(q.dob >$o$,
  $n$s.choose_any_member or q.id = any (coalesce(f.named, '{}')) or coalesce(q.dob >$n$);
select app.tmp_0122_patch('app.schedule_run(uuid, date, text)', $o$  v_blocked := case when not s.program_active then 'program_inactive' when not s.location_active then 'location_closed' when s.amount_minor is null then 'no_amount' end;$o$,
  $n$  v_amount := s.amount_minor * case when s.frequency = 'monthly_or_quarterly' and s.quarterly then 3 else 1 end;
  v_currency := s.currency;
  if s.pay_local and s.local_currency <> 'USD' and v_amount is not null then
    v_currency := s.local_currency;
    select q.usd_per_unit into v_rate from app.confirmed_rate(v_currency, p_date) q;
    v_amount := app.local_amount(v_amount, v_currency, v_rate);
  end if;
  v_blocked := case when not s.program_active then 'program_inactive' when not s.location_active then 'location_closed'
                    when s.amount_minor is null then 'no_amount' when v_amount is null then 'no_rate' end;$n$);
select app.tmp_0122_patch('app.schedule_run(uuid, date, text)', $o$s.fund_rule, 'pool', s.aid_unit, s.currency, null)$o$, $n$s.fund_rule, 'pool', s.aid_unit, v_currency, null)$n$);
select app.tmp_0122_patch('app.schedule_run(uuid, date, text)', $o$values (v_dist, s.aid_kind, s.amount_minor,$o$, $n$values (v_dist, s.aid_kind, v_amount,$n$);

-- ---- one family's own cash amount
alter table distribution_recipients add column amount_minor bigint check (amount_minor > 0);
comment on column distribution_recipients.amount_minor is 'The cash this recipient gets instead of the distribution''s cash amount. Null: the distribution''s amount.';

create function app.distribution_recipient_amount_guard() returns trigger
language plpgsql
set search_path = pg_catalog
as $$
declare v_status text;
begin
  if tg_op = 'UPDATE' and new.amount_minor is not distinct from old.amount_minor then return new; end if;
  if tg_op = 'INSERT' and new.amount_minor is null then return new; end if;
  select d.status into v_status from public.distributions d where d.id = new.distribution_id;
  -- once scheduled, phones may already hold the amount; a recipient taken off and added again starts anew
  if tg_op = 'UPDATE' and not (old.status = 'removed' and new.status = 'waiting') and (v_status <> 'pending' or old.status <> 'waiting') then
    raise exception 'the amount of a recipient changes only while the distribution is pending' using errcode = '23514';
  end if;
  if new.amount_minor is not null and not exists (select 1 from public.distribution_items i where i.distribution_id = new.distribution_id and i.kind = 'cash') then
    raise exception 'only a distribution with cash has an amount per recipient' using errcode = '23514';
  end if;
  return new;
end $$;
revoke all on function app.distribution_recipient_amount_guard() from public;
create trigger distribution_recipients_amount before insert or update on distribution_recipients
  for each row execute function app.distribution_recipient_amount_guard();

-- ---- a partner's share as a number of families
alter table distribution_funding
  add column families_limit integer check (families_limit >= 1),
  add constraint distribution_funding_share check (families_limit is null or (partner_id is not null and budget_minor is null));

-- ---- names shown to families
-- A distribution's title is usually made from its program's name. When the program has a name for families, that name replaces it; a title
-- worded by hand that does not hold the program's name is replaced as a whole, because it may name the reason in other words.
create function app.family_facing_title(p_title text, p_program uuid) returns text
language sql stable security definer
set search_path = pg_catalog
as $$
  select case
    when p.public_name_en is null then p_title
    when strpos(p_title, p.name_en) > 0 then replace(p_title, p.name_en, p.public_name_en)
    when strpos(p_title, p.name_ar) > 0 then replace(p_title, p.name_ar, p.public_name_ar)
    when p_title ~ '[ء-ي]' then p.public_name_ar
    else p.public_name_en end
  from public.programs p where p.id = p_program
$$;
revoke all on function app.family_facing_title(text, uuid) from public;
grant execute on function app.family_facing_title(text, uuid) to app_api;

select app.tmp_0122_patch('app.public_next_distributions(uuid, timestamptz)', $o$'name', d.title,$o$, $n$'name', app.family_facing_title(d.title, d.program_id),$n$);
select app.tmp_0122_patch('app.public_digital_id_at(bytea, timestamptz)', $o$select distinct pr.name_ar, pr.name_en from$o$,
  $n$select distinct coalesce(pr.public_name_ar, pr.name_ar) as name_ar, coalesce(pr.public_name_en, pr.name_en) as name_en from$n$);
drop function app.tmp_0122_patch(regprocedure, text, text);

-- ---- suggestions that read medical answers
-- The list copies MEDICAL_RULE_FIELDS in packages/shared/src/rules/facts.ts (a test compares them).
create function app.program_reads_medical(p_program uuid) returns boolean
language sql stable security definer
set search_path = pg_catalog
as $$
  select exists (select 1 from public.program_rules r, jsonb_array_elements(r.rules) k
                 where r.program_id = p_program
                   and k ->> 'field' in ('hasCondition', 'conditions', 'evacuated', 'monthsSinceEvacuation', 'urgency', 'anyCondition', 'highestUrgency'))
$$;
revoke all on function app.program_reads_medical(uuid) from public;
grant execute on function app.program_reads_medical(uuid) to app_api;

-- That such a suggestion exists says the family has an urgent medical need, so it is as private as the answer itself.
create policy medical_suggestion on review_items as restrictive for all to app_api
  using (kind <> 'program_suggestion' or app.can_medical(country_id) or not app.program_reads_medical(program_id))
  with check (kind <> 'program_suggestion' or app.can_medical(country_id) or not app.program_reads_medical(program_id));
create policy medical_suggestion on program_suggestions as restrictive for all to app_api
  using (app.can_medical(country_id) or not app.program_reads_medical(program_id))
  with check (app.can_medical(country_id) or not app.program_reads_medical(program_id));

-- As 0095, with the answer to "Would you rent?".
drop function app.suggestion_households(uuid, int);
create function app.suggestion_households(p_after uuid, p_limit int)
returns table (id uuid, country_id uuid, family_type text, governorate text, housing text, would_rent boolean, member_count int, head_id uuid, tags jsonb, enrolments jsonb)
language sql stable security definer
set search_path = pg_catalog
as $$
  select h.id, h.country_id, h.family_type, h.address ->> 'governorate', h.housing ->> 'type',
    case h.housing #>> '{answers,wouldRent}' when 'yes' then true when 'no' then false end,
    (select count(*)::int from public.persons p where p.household_id = h.id and not p.deceased),
    (select p.id from public.persons p where p.household_id = h.id and not p.deceased and p.role_in_household = 'head' order by p.created_at, p.id limit 1),
    coalesce((select jsonb_object_agg(x.person_id, x.keys) from (
      select pt.person_id, jsonb_agg(t.key order by t.key) as keys
      from public.person_tags pt join public.tags t on t.id = pt.tag_id join public.persons p on p.id = pt.person_id
      where p.household_id = h.id group by pt.person_id) x), '{}'::jsonb),
    coalesce((select jsonb_agg(jsonb_build_object('programId', e.program_id, 'status', e.status)) from public.enrollments e where e.household_id = h.id), '[]'::jsonb)
  from public.households h
  where h.status in ('active', 'active_imported') and (p_after is null or h.id > p_after)
  order by h.id limit p_limit
$$;
revoke all on function app.suggestion_households(uuid, int) from public;
grant execute on function app.suggestion_households(uuid, int) to app_worker;
