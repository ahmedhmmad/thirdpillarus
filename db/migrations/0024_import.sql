-- Spreadsheet import (Phase 2, Task 14). Check lists copy IMPORT_STATUSES in packages/shared/src/schemas/import.ts.
--
-- The API parses the CSV, seals every ID number with KMS and stores the PARSED row. Nothing here ever holds a plain ID number:
-- `raw` never has one, and the sealed value, its HMAC and its last 4 digits sit in their own columns, which the audit trigger masks.
-- The worker has no KMS and no table reads. It commits a batch through app.import_commit_chunk, which copies the sealed values
-- onto the persons rows (created with the pre-generated person_id) exactly as intake's sealed draft ids are copied.

create table import_batches (
  id uuid primary key default gen_random_uuid(),
  country_id uuid not null references countries (id),
  file_name text not null,
  sha256 text not null,
  mapping jsonb not null,
  status text not null default 'uploaded' check (status in ('uploaded', 'validated', 'committed', 'failed')),
  summary jsonb,
  row_count integer not null,
  -- set once by POST commit; the worker refuses a batch where it is null
  commit_requested_at timestamptz,
  commit_requested_by uuid references users (id),
  created_by uuid default app.setting_uuid('app.user_id'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check ((commit_requested_at is null) = (commit_requested_by is null)),
  unique (id, country_id)
);
create index import_batches_country on import_batches (country_id, created_at desc, id);

create table import_rows (
  id uuid primary key default gen_random_uuid(),
  batch_id uuid not null,
  country_id uuid not null references countries (id),
  row_number integer not null,
  household_key text not null,
  -- the parsed, normalized row; the ID number column is removed
  raw jsonb not null,
  status text not null check (status in ('ok', 'error', 'duplicate', 'skipped', 'imported')),
  -- messages = parse_messages plus what validation and the commit added
  messages text[] not null default '{}',
  parse_messages text[] not null default '{}',
  household_id uuid,
  -- the id the person row will get, so the sealed ID's AAD (person:<uuid>:national_id) matches
  person_id uuid not null,
  id_enc bytea,
  id_last4 text,
  id_hmac bytea,
  created_by uuid default app.setting_uuid('app.user_id'),
  created_at timestamptz not null default now(),
  unique (batch_id, row_number),
  unique (person_id),
  foreign key (batch_id, country_id) references import_batches (id, country_id),
  foreign key (household_id, country_id) references households (id, country_id)
);
create index import_rows_household_key on import_rows (batch_id, household_key);
create index import_rows_status on import_rows (batch_id, status);

do $$
declare t text;
begin
  foreach t in array array['import_batches', 'import_rows'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format($p$create policy country_scope on %I for all to app_api, app_public
      using (country_id = any (((select app.staff_country_ids())::uuid[])))
      with check (country_id = any (((select app.staff_country_ids())::uuid[])))$p$, t);
    execute format('create policy owner_read on %I for select to app_owner using (true)', t);
    execute format('create policy owner_update on %I for update to app_owner using (true) with check (true)', t);
    execute format('revoke all on %I from app_worker, app_hooks, app_migrator, app_public', t);
    execute format('grant select, insert, update on %I to app_api', t);
  end loop;
end $$;

select app.attach_audit('import_batches');
select app.attach_audit('import_rows', array['id_enc', 'id_hmac', 'id_last4']);

-- Policies the commit function (which runs as app_owner, bound by FORCE RLS) needs to create what it creates.
create policy owner_insert on households for insert to app_owner with check (true);
create policy owner_insert on persons for insert to app_owner with check (true);
create policy owner_insert on person_contacts for insert to app_owner with check (true);
create policy owner_insert on enrollments for insert to app_owner with check (true);
-- program_countries is FORCE RLS with no owner policy yet; the function reads it to resolve a program code in the batch's country.
create policy owner_read on program_countries for select to app_owner using (true);

-- Commits up to p_limit households of a validated, commit-requested batch in ONE transaction (one call), so a failed chunk leaves nothing.
-- Re-running is safe: only rows still `ok` / `duplicate` are picked up, and each household's rows leave those states in the same transaction.
-- The country and the user come from the batch, never from the caller: the function pins app.country_ids (so app.next_ref_code's scope check
-- passes for exactly this batch's country) and app.user_id (the user who committed, so created_by and the audit log name them), then restores both.
-- Returns the number of households handled (imported or skipped); 0 means nothing was left, and the batch is then marked committed.
create function app.import_commit_chunk(p_batch uuid, p_limit integer default 50) returns integer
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
revoke all on function app.import_commit_chunk(uuid, integer) from public;
grant execute on function app.import_commit_chunk(uuid, integer) to app_worker;

-- The worker calls this when the job has used its last retry, so the user can see it failed and commit again.
create function app.import_mark_failed(p_batch uuid) returns void
language sql security definer
set search_path = pg_catalog
as $$
  update public.import_batches set status = 'failed', updated_at = now(), summary = coalesce(summary, '{}'::jsonb) || '{"failed":true}'::jsonb
   where id = p_batch and status = 'validated' and commit_requested_at is not null
$$;
revoke all on function app.import_mark_failed(uuid) from public;
grant execute on function app.import_mark_failed(uuid) to app_worker;
