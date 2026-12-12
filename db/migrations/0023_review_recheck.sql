-- Task 13 fix: the daily recheck keeps a person's open zakat_review item in step with the newest assessment.
-- Same function and signature as 0020 (a deployed migration, left as is) plus the review_items step; grants are unchanged.
create policy owner_update on review_items for update to app_owner using (true) with check (true);

create or replace function app.write_recheck(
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

  -- keep the person's open zakat_review item in step (Task 13): needs_review follows the newest assessment, anything else settles it
  if p_outcome = 'needs_review' then
    update public.review_items set assessment_id = v_assessment where person_id = p_person and kind = 'zakat_review' and status = 'open';
  else
    update public.review_items
       set status = 'done', decision = jsonb_build_object('auto', 'superseded', 'assessmentId', v_assessment::text), decided_at = now()
     where person_id = p_person and kind = 'zakat_review' and status = 'open';
  end if;

  if p_notify_user is not null then
    insert into public.staff_notifications (user_id, country_id, kind, payload)
    values (p_notify_user, v_country, 'zakat_changes', jsonb_build_object('runId', p_run, 'householdId', v_household))
    on conflict do nothing;
  end if;
  return true;
end $$;
