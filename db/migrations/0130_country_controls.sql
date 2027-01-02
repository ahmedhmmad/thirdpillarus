-- The controls of the Country settings page (owner, 2027-01-02): add a country, and stop offering a program in one.
--   * A new country needs no other row: System Admins work in every country, and the counters start themselves.
--   * A program is taken out of a country only when nothing of it is going on there (ProgramsService.detachCountry says why not). What it paid
--     stays. Its schedule goes with it, so the nightly job has nothing to run; the runs already made are what the schedule's key needs gone too.
--   * The application page gets the country's form switches and the language it opens in.
-- Recovery: forward fix only (grants, and one function replaced).

grant insert on countries to app_api;
grant delete on program_countries to app_api;

-- A definer function: the API may not delete schedules or their runs in any other way.
create function app.drop_program_country(p_program uuid, p_country uuid) returns void
language plpgsql security definer
set search_path = pg_catalog, pg_temp
as $$
begin
  if not (p_country = any (app.staff_country_ids())) then
    raise exception 'country is out of scope' using errcode = '42501';
  end if;
  if exists (select 1 from public.distribution_schedules s where s.program_id = p_program and s.country_id = p_country and s.active) then
    raise exception 'the schedule is still on' using errcode = '55000';
  end if;
  delete from public.distribution_schedule_runs r using public.distribution_schedules s
    where r.schedule_id = s.id and s.program_id = p_program and s.country_id = p_country;
  delete from public.distribution_schedules s where s.program_id = p_program and s.country_id = p_country;
end
$$;
revoke all on function app.drop_program_country(uuid, uuid) from public;
grant execute on function app.drop_program_country(uuid, uuid) to app_api;

create or replace function app.public_apply_config(p_code text) returns jsonb
language sql stable security definer
set search_path = pg_catalog
as $$
  select jsonb_build_object(
    'countryId', c.id,
    'code', c.code,
    'nameAr', c.name_ar,
    'nameEn', c.name_en,
    'phoneCode', c.phone_code,
    'currency', c.currency,
    'familyEmailAllowed', coalesce((c.settings ->> 'familyEmailAllowed')::boolean, false),
    'applicationsOpen', c.locked_at is null and coalesce((c.settings ->> 'applicationsOpen')::boolean, false),
    'pausedMessage', coalesce(c.settings -> 'applicationsPausedMessage', jsonb_build_object('ar', '', 'en', '')),
    'formLanguage', case when c.settings ->> 'formLanguage' = 'en' then 'en' else 'ar' end,
    'gazaArrival', case when jsonb_typeof(c.settings -> 'askGazaArrival') = 'boolean' then (c.settings ->> 'askGazaArrival')::boolean else c.code = 'EG' end,
    'displacedHousing', case when jsonb_typeof(c.settings -> 'displacedHousing') = 'boolean' then (c.settings ->> 'displacedHousing')::boolean else true end,
    'helpline', nullif(btrim(c.settings ->> 'helpline'), ''),
    'turnstileSiteKey', (select m.turnstile_site_key from public.messaging_config m where m.id = 1),
    'wakalah', (select jsonb_build_object('version', w.label, 'ar', w.text_ar ->> 'statement', 'en', w.text_en ->> 'statement')
                from public.wakalah_wordings w where w.in_use_from <= clock_timestamp() order by w.in_use_from desc limit 1))
  from public.countries c
  where c.code = upper(p_code)
$$;
