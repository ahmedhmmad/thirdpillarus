-- Task 14 fix: the import commit checks id_hmac again. The dry run is advisory (persons_id_hmac is not unique), so a person created
-- after validate (another import batch, an intake) must not be created a second time. Same function and signature as 0024, plus the
-- check and a per-country advisory lock so two batches of a country never commit a chunk at once. Grants are unchanged.
create or replace function app.import_commit_chunk(p_batch uuid, p_limit integer default 50) returns integer
language plpgsql security definer
set search_path = pg_catalog
as $$
declare
  b public.import_batches%rowtype;
  v_old_countries text;
  v_old_user text;
  v_include boolean;
  v_n integer := 0;
  hk text;
  r record;
  v_hh uuid;
  v_status text;
  v_cur boolean;
  v_ref text;
  v_settings uuid;
  v_codes text[];
  v_found integer;
  v_role text;
  v_assessment uuid;
  v_item uuid;
  v_t timestamptz;
begin
  if p_limit is null or p_limit < 1 or p_limit > 500 then
    raise exception 'import_commit_chunk: limit must be 1 to 500' using errcode = '22023';
  end if;
  select * into b from public.import_batches where id = p_batch for update;
  if not found then
    raise exception 'import batch not found' using errcode = 'P0002';
  end if;
  if b.status = 'committed' then
    return 0;
  end if;
  if b.status <> 'validated' or b.commit_requested_at is null then
    raise exception 'import batch is not ready to commit' using errcode = 'P0001';
  end if;

  -- batches of one country commit one chunk at a time, so the ID check below sees every committed person
  perform pg_advisory_xact_lock(hashtext('import_commit:' || b.country_id::text));
  v_old_countries := current_setting('app.country_ids', true);
  v_old_user := current_setting('app.user_id', true);
  perform set_config('app.country_ids', b.country_id::text, true);
  perform set_config('app.user_id', b.commit_requested_by::text, true);
  v_include := coalesce((b.mapping ->> 'includeDuplicates')::boolean, false);
  v_t := clock_timestamp();

  for hk in
    select household_key from public.import_rows
    where batch_id = p_batch and status in ('ok', 'duplicate')
    group by household_key order by min(row_number) limit p_limit
  loop
    v_n := v_n + 1;

    -- a household is the unit: any error, or (unless includeDuplicates) any duplicate, leaves all of its rows out
    if exists (select 1 from public.import_rows where batch_id = p_batch and household_key = hk and status = 'error') then
      update public.import_rows set status = 'skipped', messages = messages || array['skipped:household_has_errors']
       where batch_id = p_batch and household_key = hk and status in ('ok', 'duplicate');
      continue;
    end if;
    -- the dry run is advisory: a person with the same ID number may have been created since (another batch, an intake), so check again here
    if not v_include and exists (
      select 1 from public.import_rows ir
       where ir.batch_id = p_batch and ir.household_key = hk and ir.status in ('ok', 'duplicate') and ir.id_hmac is not null
         and exists (select 1 from public.persons p where p.country_id = b.country_id and p.id_hmac = ir.id_hmac)
    ) then
      update public.import_rows set status = 'skipped', messages = messages || array['duplicate_at_commit']
       where batch_id = p_batch and household_key = hk and status in ('ok', 'duplicate');
      continue;
    end if;
    if not v_include and exists (select 1 from public.import_rows where batch_id = p_batch and household_key = hk and status = 'duplicate') then
      update public.import_rows set status = 'skipped', messages = messages || array['skipped:duplicate']
       where batch_id = p_batch and household_key = hk and status in ('ok', 'duplicate');
      continue;
    end if;

    select (array_agg(raw ->> 'status' order by row_number) filter (where raw ->> 'status' is not null))[1] into v_status
      from public.import_rows where batch_id = p_batch and household_key = hk;
    v_cur := coalesce(v_status, 'applicant') = 'current';

    select coalesce(array_agg(distinct lower(c)), '{}') into v_codes
      from public.import_rows ir, jsonb_array_elements_text(ir.raw -> 'programCodes') c
     where ir.batch_id = p_batch and ir.household_key = hk;
    if v_cur and coalesce(array_length(v_codes, 1), 0) > 0 then
      select count(*) into v_found from public.programs p
        join public.program_countries pc on pc.program_id = p.id and pc.country_id = b.country_id
       where p.active and lower(p.code) = any (v_codes);
      if v_found <> array_length(v_codes, 1) then
        update public.import_rows set status = 'skipped', messages = messages || array['skipped:program_unknown']
         where batch_id = p_batch and household_key = hk and status in ('ok', 'duplicate');
        continue;
      end if;
    end if;

    v_ref := case when v_cur then app.next_ref_code(b.country_id) end;
    insert into public.households (country_id, status, intake_source, preferred_language, case_worker_id, ref_code)
    values (b.country_id, case when v_cur then 'active_imported' else 'pending_review' end, 'import', 'ar', b.commit_requested_by, v_ref)
    returning id into v_hh;

    select id into v_settings from app.current_zakat_settings(b.country_id);

    for r in
      select * from public.import_rows where batch_id = p_batch and household_key = hk and status in ('ok', 'duplicate') order by row_number
    loop
      v_role := case
        when (r.raw ->> 'isHead')::boolean then 'head'
        else coalesce(r.raw ->> 'relation',
                      case when (r.raw ->> 'dob')::date > (current_date - interval '18 years')::date then 'child' else 'other_adult' end)
      end;
      insert into public.persons (id, country_id, household_id, role_in_household, name_ar, name_en, dob, gender, id_number_enc, id_last4, id_hmac, details)
      values (r.person_id, b.country_id, v_hh, v_role, r.raw ->> 'nameAr', r.raw ->> 'nameEn', (r.raw ->> 'dob')::date, r.raw ->> 'gender',
              r.id_enc, r.id_last4, r.id_hmac, jsonb_build_object('import', jsonb_build_object('batchId', b.id, 'row', r.row_number)));

      if r.raw ->> 'phone' is not null then
        insert into public.phone_numbers (e164) values (r.raw ->> 'phone') on conflict (e164) do nothing;
        insert into public.person_contacts (country_id, person_id, phone_number_id, contact_role)
        select b.country_id, r.person_id, id, 'own' from public.phone_numbers where e164 = r.raw ->> 'phone';
      end if;

      -- Review Focus 2: an imported person is never eligible; every one goes to the Sharia review queue
      insert into public.zakat_assessments (country_id, person_id, answers, settings_version_id, outcome, reasons, change_reason_kind, change_detail, created_at)
      values (b.country_id, r.person_id, '{"muslim":"unsure","sayyid":"unsure","wealth":null}'::jsonb, v_settings, 'needs_review', array['imported'], 'import', b.id::text, v_t)
      returning id into v_assessment;
      insert into public.zakat_eligibility_determinations (country_id, person_id, status, reason, valid_from, valid_to, assessment_id, settings_version_id)
      values (b.country_id, r.person_id, 'needs_review', 'imported', v_t, null, v_assessment, v_settings);
      -- openReviewItem semantics: one open zakat_review per person; a reused one follows the newest assessment
      v_item := null;
      insert into public.review_items (country_id, kind, household_id, person_id, assessment_id)
      values (b.country_id, 'zakat_review', v_hh, r.person_id, v_assessment)
      on conflict do nothing
      returning id into v_item;
      if v_item is null then
        update public.review_items set assessment_id = v_assessment where person_id = r.person_id and kind = 'zakat_review' and status = 'open';
      end if;

      update public.import_rows set status = 'imported', household_id = v_hh where id = r.id;
    end loop;

    if v_cur then
      insert into public.enrollments (country_id, household_id, program_id, status)
      select b.country_id, v_hh, p.id, 'active' from public.programs p
        join public.program_countries pc on pc.program_id = p.id and pc.country_id = b.country_id
       where p.active and lower(p.code) = any (v_codes)
      on conflict do nothing;
    else
      insert into public.review_items (country_id, kind, household_id) values (b.country_id, 'application', v_hh) on conflict do nothing;
    end if;
  end loop;

  if not exists (select 1 from public.import_rows where batch_id = p_batch and status in ('ok', 'duplicate')) then
    update public.import_batches set status = 'committed', updated_at = now(),
           summary = coalesce(summary, '{}'::jsonb) || (
             select jsonb_build_object(
               'imported', count(*) filter (where status = 'imported'),
               'skipped', count(*) filter (where status = 'skipped'),
               'errors', count(*) filter (where status = 'error'),
               'committedAt', now())
               from public.import_rows where batch_id = p_batch)
     where id = p_batch;
  end if;

  perform set_config('app.country_ids', coalesce(v_old_countries, ''), true);
  perform set_config('app.user_id', coalesce(v_old_user, ''), true);
  return v_n;
end $$;
