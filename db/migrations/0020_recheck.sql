-- Task 11: daily zakat recheck (worker) and in-app staff notifications.
-- The worker has no table reads: it works through the definer functions below.
-- app.current_zakat_settings and app.zakat_prices are the ONE copy of the settings-selection and rate-selection rules,
-- used by the API's assessments and by the worker's recheck.

create table staff_notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users (id),
  country_id uuid not null references countries (id),
  kind text not null check (kind in ('zakat_changes')),
  -- ids only: never names or outcome values
  payload jsonb not null default '{}'::jsonb,
  read_at timestamptz,
  created_at timestamptz not null default now()
);
create index staff_notifications_user on staff_notifications (user_id, created_at desc, id);
create index staff_notifications_unread on staff_notifications (user_id) where read_at is null;
-- one notice per changed household per case worker per recheck run
create unique index staff_notifications_run on staff_notifications (user_id, kind, (payload ->> 'runId'), (payload ->> 'householdId'));

alter table staff_notifications enable row level security;
alter table staff_notifications force row level security;
create policy own_read on staff_notifications for select to app_api
  using (user_id = app.setting_uuid('app.user_id') and country_id = any (((select app.staff_country_ids())::uuid[])));
create policy own_mark_read on staff_notifications for update to app_api
  using (user_id = app.setting_uuid('app.user_id') and country_id = any (((select app.staff_country_ids())::uuid[])))
  with check (user_id = app.setting_uuid('app.user_id') and country_id = any (((select app.staff_country_ids())::uuid[])));
create policy owner_read on staff_notifications for select to app_owner using (true);
create policy owner_insert on staff_notifications for insert to app_owner with check (true);
revoke all on staff_notifications from app_worker, app_hooks, app_migrator, app_public;
grant select on staff_notifications to app_api;
grant update (read_at) on staff_notifications to app_api;
select app.attach_audit('staff_notifications');

-- Policies the definer functions (which run as app_owner, bound by FORCE RLS) need.
create policy owner_write on zakat_assessments for insert to app_owner with check (true);
create policy owner_write on zakat_eligibility_determinations for insert to app_owner with check (true);
create policy owner_close on zakat_eligibility_determinations for update to app_owner using (true) with check (true);
-- a row lock (the same lock the API takes) needs an UPDATE policy; with check false so no real update passes
create policy owner_lock on persons for update to app_owner using (true) with check (false);
create policy owner_insert on outbox_messages for insert to app_owner with check (true);
create policy owner_read on outbox_messages for select to app_owner using (true);

-- The settings version in force for a country: its own newest, else the newest global; no row when neither exists.
create function app.current_zakat_settings(p_country uuid) returns setof public.zakat_settings_versions
language sql stable security definer
set search_path = pg_catalog
as $$
  select * from public.zakat_settings_versions
  where effective_from <= now() and (country_id is null or country_id = p_country)
  order by (country_id is not null) desc, effective_from desc, created_at desc, id desc
  limit 1
$$;
revoke all on function app.current_zakat_settings(uuid) from public;
grant execute on function app.current_zakat_settings(uuid) to app_api, app_worker;

-- Prices for one assessment: latest confirmed, not superseded rates on or before today (UTC).
-- Metals come STRICTLY from the settings' price source (global = country_id null, local = the country's own rows), no fallback;
-- the answers' currency is a global rate (USD is 1). ok = false when the threshold metal or a needed currency rate is missing.
create function app.zakat_prices(p_country uuid, p_price_source text, p_threshold_metal text, p_currency text)
returns table (ok boolean, gold_usd text, silver_usd text, usd_per_unit text, rate_ids uuid[])
language plpgsql stable security definer
set search_path = pg_catalog
as $$
declare
  v_local boolean := p_price_source = 'local';
  g_id uuid; g_usd text; s_id uuid; s_usd text; f_id uuid; f_usd text;
  v_ids uuid[];
begin
  select r.id, r.usd_per_unit::text into g_id, g_usd from public.rates r
   where r.currency = 'XAU' and r.status = 'confirmed' and r.rate_date <= (now() at time zone 'utc')::date
     and (case when v_local then r.country_id = p_country else r.country_id is null end)
     and not exists (select 1 from public.rates x where x.supersedes_id = r.id and x.status = 'confirmed')
   order by r.rate_date desc, r.created_at desc limit 1;
  select r.id, r.usd_per_unit::text into s_id, s_usd from public.rates r
   where r.currency = 'XAG' and r.status = 'confirmed' and r.rate_date <= (now() at time zone 'utc')::date
     and (case when v_local then r.country_id = p_country else r.country_id is null end)
     and not exists (select 1 from public.rates x where x.supersedes_id = r.id and x.status = 'confirmed')
   order by r.rate_date desc, r.created_at desc limit 1;
  v_ids := array(select i from unnest(array[g_id, s_id]) i where i is not null);
  if (case when p_threshold_metal = 'gold' then g_id else s_id end) is null then
    return query select false, null::text, null::text, null::text, v_ids;
    return;
  end if;
  f_usd := '1';
  if p_currency is not null and p_currency <> 'USD' then
    select r.id, r.usd_per_unit::text into f_id, f_usd from public.rates r
     where r.currency = p_currency and r.status = 'confirmed' and r.rate_date <= (now() at time zone 'utc')::date and r.country_id is null
       and not exists (select 1 from public.rates x where x.supersedes_id = r.id and x.status = 'confirmed')
     order by r.rate_date desc, r.created_at desc limit 1;
    if f_id is null then
      return query select false, null::text, null::text, null::text, v_ids;
      return;
    end if;
    v_ids := v_ids || f_id;
  end if;
  -- The metal that is not the threshold is never read by the engine; '0' stands in when it has no rate.
  return query select true, coalesce(g_usd, '0'), coalesce(s_usd, '0'), f_usd, v_ids;
end $$;
revoke all on function app.zakat_prices(uuid, text, text, text) from public;
grant execute on function app.zakat_prices(uuid, text, text, text) to app_api, app_worker;

-- A person's current standing as the child rules read it: the latest determination's assessment, and an EXPIRED determination
-- (valid_to passed) reads needs_review / expired with no amounts. The one copy of the rule.
-- zakat_standing_scoped runs as the caller, so RLS limits it to the caller's countries: the API uses it (a person elsewhere reads as no row).
create function app.zakat_standing_scoped(p_person uuid)
returns table (outcome text, reasons text[], net text, nisab text, close boolean, expired boolean)
language sql stable
set search_path = pg_catalog
as $$
  select case when x.expired then 'needs_review' else a.outcome end,
         case when x.expired then array['expired']::text[] else a.reasons end,
         case when x.expired then null else a.net_wealth_usd_minor::text end,
         case when x.expired then null else a.nisab_usd_minor::text end,
         case when x.expired then false else a.close_to_nisab end,
         x.expired
  from (select d.assessment_id, (d.valid_to is not null and d.valid_to <= now()) as expired
          from public.zakat_eligibility_determinations d where d.person_id = p_person
         order by d.valid_from desc, d.created_at desc, d.id limit 1) x
  join public.zakat_assessments a on a.id = x.assessment_id
$$;
revoke all on function app.zakat_standing_scoped(uuid) from public;
grant execute on function app.zakat_standing_scoped(uuid) to app_api;

-- The worker has no country session, so its copy is a definer wrapper (app_owner reads through its owner_read policies). app_worker only.
create function app.zakat_standing(p_person uuid)
returns table (outcome text, reasons text[], net text, nisab text, close boolean, expired boolean)
language sql stable security definer
set search_path = pg_catalog
as $$
  select * from app.zakat_standing_scoped(p_person)
$$;
revoke all on function app.zakat_standing(uuid) from public;
grant execute on function app.zakat_standing(uuid) to app_worker;

-- Everyone with a CURRENT determination (not deceased, valid_to not passed) in scope, with their latest stored answers and what the TypeScript guardian
-- rules need. p_country null = every country.
create function app.recheck_candidates(p_country uuid)
returns table (
  person_id uuid, country_id uuid, household_id uuid, role_in_household text, age int, family_type text,
  notify_user_id uuid, answers jsonb, determination_id uuid, det_status text, det_reason text,
  relations jsonb, father_sayyid text, head_fallback_id uuid
)
language sql stable security definer
set search_path = pg_catalog
as $$
  select p.id, p.country_id, p.household_id, p.role_in_household,
         case when p.dob is null then null else date_part('year', age((now() at time zone 'utc')::date, p.dob))::int end,
         h.family_type,
         (select u.id from public.users u where u.id = coalesce(h.case_worker_id, h.created_by) and u.deactivated_at is null),
         a.answers, d.id, d.status, d.reason,
         coalesce((
           select jsonb_agg(jsonb_build_object('relation', r.relation, 'relatedPersonId', r.related_person_id, 'details', r.details,
                                               'relatedHouseholdId', rp.household_id, 'relatedRole', rp.role_in_household, 'relatedDeceased', rp.deceased) order by r.created_at, r.id)
           from public.person_relations r left join public.persons rp on rp.id = r.related_person_id
           where r.person_id = p.id and r.country_id = p.country_id), '[]'::jsonb),
         (select fa.sayyid
            from (select r.related_person_id from public.person_relations r
                   where r.person_id = p.id and r.relation = 'father' order by r.created_at, r.id limit 1) fr
            left join lateral (select z.answers ->> 'sayyid' as sayyid from public.zakat_assessments z
                                where z.person_id = fr.related_person_id order by z.created_at desc, z.id desc limit 1) fa on true),
         (select x.id from public.persons x
           where x.household_id = p.household_id and x.country_id = p.country_id and x.role_in_household = 'head' and not x.deceased and x.id <> p.id
           order by x.created_at, x.id limit 1)
  from public.persons p
  join public.households h on h.id = p.household_id
  -- the person's latest determination, kept only while it has not expired (expired ones are left to the review queue)
  join lateral (select l.id, l.status, l.reason from (
                  select d0.id, d0.status, d0.reason, d0.valid_to from public.zakat_eligibility_determinations d0 where d0.person_id = p.id
                   order by d0.valid_from desc, d0.created_at desc, d0.id limit 1
                ) l where l.valid_to is null or l.valid_to > now()) d on true
  join lateral (select z.answers from public.zakat_assessments z where z.person_id = p.id order by z.created_at desc, z.id desc limit 1) a on true
  where not p.deceased and (p_country is null or p.country_id = p_country)
  order by p.country_id, p.created_at, p.id
$$;
revoke all on function app.recheck_candidates(uuid) from public;
grant execute on function app.recheck_candidates(uuid) to app_worker;

-- Writes one recheck result: assessment (kind recheck), closes the open determination, opens the new one, and (once per
-- run and household) the case worker's notice. Skips (false) when the person's current determination is no longer the one
-- the result was computed from (an edit landed in between): the newer answer stands.
create function app.write_recheck(
  p_person uuid, p_prev_determination uuid, p_settings uuid, p_rate_ids uuid[], p_nisab text, p_net text,
  p_outcome text, p_reasons text[], p_close boolean, p_detail text, p_run uuid, p_notify_user uuid
) returns boolean
language plpgsql security definer
set search_path = pg_catalog
as $$
declare
  v_country uuid; v_household uuid; v_cur uuid; v_answers jsonb; v_valid_to timestamptz; v_t timestamptz; v_assessment uuid;
begin
  if p_outcome is null or p_outcome not in ('eligible', 'not_eligible_nisab', 'not_eligible_banu_hashim', 'not_eligible_non_muslim', 'needs_review') then
    raise exception 'invalid outcome %', p_outcome using errcode = '22023';
  end if;
  select p.country_id, p.household_id into v_country, v_household from public.persons p where p.id = p_person for update;
  if v_country is null then return false; end if;
  -- the settings version must be global or the person's own country's
  if p_settings is not null and not exists (
       select 1 from public.zakat_settings_versions s where s.id = p_settings and (s.country_id is null or s.country_id = v_country)) then
    raise exception 'settings version % does not apply to the person''s country', p_settings using errcode = '22023';
  end if;
  select d.id into v_cur from public.zakat_eligibility_determinations d where d.person_id = p_person
   order by d.valid_from desc, d.created_at desc, d.id limit 1;
  if v_cur is distinct from p_prev_determination then return false; end if;
  select z.answers into v_answers from public.zakat_assessments z where z.person_id = p_person order by z.created_at desc, z.id desc limit 1;
  if v_answers is null then return false; end if;
  -- a recheck never extends validity: the new determination keeps the previous one's valid_to (null = ad hoc stays ad hoc)
  select d.valid_to into v_valid_to from public.zakat_eligibility_determinations d where d.id = v_cur;
  v_t := clock_timestamp();
  -- the determination expired since it was read: the new row could not carry its valid_to (valid_to >= valid_from), and an expired one is for review
  if v_valid_to is not null and v_valid_to <= v_t then return false; end if;

  insert into public.zakat_assessments (country_id, person_id, answers, settings_version_id, rate_ids, nisab_usd_minor, net_wealth_usd_minor,
                                        outcome, reasons, close_to_nisab, change_reason_kind, change_detail, created_at)
  values (v_country, p_person, v_answers, p_settings, p_rate_ids, p_nisab::bigint, p_net::bigint, p_outcome, p_reasons, p_close, 'recheck', p_detail, v_t)
  returning id into v_assessment;
  update public.zakat_eligibility_determinations set valid_to = v_t
   where person_id = p_person and (valid_to is null or valid_to > v_t);
  insert into public.zakat_eligibility_determinations (country_id, person_id, status, reason, valid_from, valid_to, assessment_id, rate_ids, settings_version_id)
  values (v_country, p_person, p_outcome, array_to_string(p_reasons, ','), v_t,
          v_valid_to, v_assessment, p_rate_ids, p_settings);

  if p_notify_user is not null then
    insert into public.staff_notifications (user_id, country_id, kind, payload)
    values (p_notify_user, v_country, 'zakat_changes', jsonb_build_object('runId', p_run, 'householdId', v_household))
    on conflict do nothing;
  end if;
  return true;
end $$;
revoke all on function app.write_recheck(uuid, uuid, uuid, uuid[], text, text, text, text[], boolean, text, uuid, uuid) from public;
grant execute on function app.write_recheck(uuid, uuid, uuid, uuid[], text, text, text, text[], boolean, text, uuid, uuid) to app_worker;

-- The worker may queue only the name-free zakat_changes email (the outbox's allowlist check still applies to vars).
create function app.queue_zakat_changes_email(p_user uuid, p_vars jsonb, p_key text) returns uuid
language sql security definer
set search_path = pg_catalog
as $$
  insert into public.outbox_messages (idempotency_key, channel, recipient_kind, recipient_user_id, template, vars)
  values (p_key, 'email', 'staff', p_user, 'zakat_changes', p_vars)
  on conflict (idempotency_key) do nothing
  returning id
$$;
revoke all on function app.queue_zakat_changes_email(uuid, jsonb, text) from public;
grant execute on function app.queue_zakat_changes_email(uuid, jsonb, text) to app_worker;
