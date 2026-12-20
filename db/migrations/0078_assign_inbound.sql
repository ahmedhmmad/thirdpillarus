-- Phase 4c, Task 9: staff link a reply from a shared number (in one country, not linked) or an unknown number (no country) to a household.
--   * app_api may only read inbound_messages and inbound_media (0059, 0072), and a null-country row is hidden from it by RLS, so this definer
--     function does the update. It checks the caller itself: a row with a country only for a session of that country (the API checks the
--     Country Manager permission), a row with no country only for a System Admin (as 0060).
--   * Links only the named rows that are still unlinked and come from the same number as the first one (plan call 8), sets the country on
--     them and on their media (S3 keys hold no country: nothing moves), and opens the household's 'reply' item (one open per household).
--   * Returns how many rows it linked; 0 when the first row is not assignable by this caller.
-- Recovery: forward fix only (add-only); drop the function to undo.
create function app.assign_inbound(p_ids bigint[], p_country uuid, p_household uuid, p_person uuid) returns int
language plpgsql security definer
set search_path = pg_catalog
as $$
declare
  v_admin boolean;
  v_from text;
  v_ids bigint[];
  v_n int;
begin
  if not exists (select 1 from public.persons p where p.id = p_person and p.household_id = p_household and p.country_id = p_country) then
    return 0;
  end if;
  v_admin := exists (select 1 from public.user_country_roles r where r.user_id = app.setting_uuid('app.user_id') and r.role = 'system_admin');
  select m.from_e164 into v_from from public.inbound_messages m where m.id = p_ids[1];
  select coalesce(array_agg(m.id), '{}') into v_ids
  from public.inbound_messages m
  where m.id = any (p_ids) and m.from_e164 = v_from and m.household_id is null
    and ((m.country_id = p_country and p_country = any (app.staff_country_ids())) or (m.country_id is null and v_admin));
  if not (p_ids[1] = any (v_ids)) then
    return 0;
  end if;
  update public.inbound_messages set country_id = p_country, household_id = p_household, person_id = p_person where id = any (v_ids) and household_id is null;
  get diagnostics v_n = row_count;
  -- another assign got there first (the rows above were read before its update committed): this one changes nothing
  if v_n = 0 then
    return 0;
  end if;
  update public.inbound_media set country_id = p_country where inbound_id = any (v_ids) and country_id is null;
  insert into public.review_items (country_id, kind, household_id, person_id) values (p_country, 'reply', p_household, p_person) on conflict do nothing;
  return v_n;
end $$;
revoke all on function app.assign_inbound(bigint[], uuid, uuid, uuid) from public;
grant execute on function app.assign_inbound(bigint[], uuid, uuid, uuid) to app_api;
