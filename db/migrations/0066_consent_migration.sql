-- Phase 4b, Task 16: the legacy consent migration (design 7, 12.5) and consent in imports.
--   * consent_migration_batches gets the "run authorized" columns: a run is requested by the API (status stays dry_run) and finished by the
--     worker, which sets status applied. The undo is recorded in summary.undo.
--   * app.consent_migration_plan(batch): the ONE classification both the dry run (API) and the run (worker) use, so they cannot disagree.
--     It lists every (person, number) of the batch's country in the batch's household statuses with a category:
--       not_eligible, no_phone, invalid_phone, already_consented, opted_out, relative_number, shared_across_households, ambiguous,
--       exception_resolved, grant
--     and, for `grant`, the purposes still to grant per channel. A tuple (person, number, channel, purpose) is never granted when it is
--     already granted, when ANY withdrawal exists for it, or when the number's latest STOP on that channel has no later START.
--   * app.consent_migration_hash(batch): fingerprint of the plan; the run refuses when it differs from the dry run's.
--   * app.consent_migration_apply(batch): writes the legacy_consent events and the exceptions of an authorized batch in one transaction.
--     Idempotent: a second call finds the tuples already granted and the exceptions already open, and adds nothing.
--   * app.messaging_number_stopped(phone, channel) and app.import_consent_grant(...): the import path (the commit function grants the
--     consent an import row carries; never over a withdrawal).
--   * app.import_commit_chunk is redefined from 0025 with ONE addition: the consent step after the person's phone is stored.
-- Recovery: forward fix only. Events are never edited or deleted; an undo is a new `withdrawn` event with source legacy_undo.

alter table consent_migration_batches
  add column run_requested_at timestamptz,
  add column run_requested_by uuid references users (id),
  add column run_reason text;

create policy owner_all on consent_migration_batches for all to app_owner using (true) with check (true);

-- Is the number's latest STOP on this channel still unanswered by a START? (Any person on the number, any country.)
create function app.messaging_number_stopped(p_phone uuid, p_channel text) returns boolean
language sql stable security definer
set search_path = pg_catalog
as $$
  select coalesce((
    select c.source = 'stop_reply'
    from public.messaging_consents c
    where c.phone_number_id = p_phone and p_channel = any (c.channels) and c.source in ('stop_reply', 'start_reply')
    order by c.recorded_at desc, c.id desc limit 1), false)
$$;
revoke all on function app.messaging_number_stopped(uuid, text) from public;
grant execute on function app.messaging_number_stopped(uuid, text) to app_api, app_worker;

-- ---- the plan
create function app.consent_migration_plan(p_batch uuid)
returns table (out_person uuid, out_household uuid, out_ref text, out_phone uuid, out_e164 text, out_category text,
               out_wa text[], out_sms text[], out_blocked int)
language plpgsql stable security definer
set search_path = pg_catalog
as $$
declare
  b public.consent_migration_batches%rowtype;
  v_purposes text[];
  v_channels text[];
  v_statuses text[];
  v_code text;
begin
  select * into b from public.consent_migration_batches where id = p_batch;
  if not found then raise exception 'consent migration batch not found' using errcode = 'P0002'; end if;
  v_purposes := coalesce(nullif(array(select jsonb_array_elements_text(b.scope -> 'purposes')), '{}'),
                         array['application_updates', 'digital_id', 'assistance_notifications']);
  v_channels := coalesce(nullif(array(select jsonb_array_elements_text(b.scope -> 'channels')), '{}'), array['whatsapp', 'sms']);
  v_statuses := coalesce(nullif(array(select jsonb_array_elements_text(b.scope -> 'statuses')), '{}'), array['active', 'active_imported', 'waiting_list']);
  select c.phone_code into v_code from public.countries c where c.id = b.country_id;

  return query
  with cand as (
    select p.id as pid, p.household_id as hid, h.ref_code as ref, p.created_at as p_at, p.deceased as dead,
           pc.phone_number_id as phid, pc.contact_role as role, pc.created_at as c_at, pn.e164 as e164
    from public.persons p
    join public.households h on h.id = p.household_id and h.country_id = p.country_id
    left join public.person_contacts pc on pc.person_id = p.id and pc.phone_number_id is not null
    left join public.phone_numbers pn on pn.id = pc.phone_number_id
    where p.country_id = b.country_id and h.status = any (v_statuses)
  ),
  hh_on_phone as (
    select pc.phone_number_id as phid, count(distinct pe.household_id) as n
    from public.person_contacts pc join public.persons pe on pe.id = pc.person_id
    where pc.phone_number_id in (select x.phid from cand x where x.phid is not null)
    group by pc.phone_number_id
  ),
  ev as (
    select c.person_id as pid, c.phone_number_id as phid, ch, pu, c.status, c.recorded_at, c.id
    from public.messaging_consents c, unnest(c.channels) as ch, unnest(c.purposes) as pu
    where c.phone_number_id in (select x.phid from cand x where x.phid is not null) and c.person_id is not null
  ),
  cur as (
    select distinct on (e.pid, e.phid, e.ch, e.pu) e.pid, e.phid, e.ch, e.pu, e.status
    from ev e order by e.pid, e.phid, e.ch, e.pu, e.recorded_at desc, e.id desc
  ),
  wd as (select distinct e.pid, e.phid, e.ch, e.pu from ev e where e.status = 'withdrawn'),
  grid as (select ch, pu from unnest(v_channels) as ch, unnest(v_purposes) as pu),
  scored as (
    select x.*,
      (select count(*) from grid g where exists (select 1 from cur where cur.pid = x.pid and cur.phid = x.phid and cur.ch = g.ch and cur.pu = g.pu and cur.status = 'granted')) as n_granted,
      (select count(*) from grid g) as n_total,
      (select count(*) from grid g
        where not exists (select 1 from cur where cur.pid = x.pid and cur.phid = x.phid and cur.ch = g.ch and cur.pu = g.pu and cur.status = 'granted')
          and (exists (select 1 from wd where wd.pid = x.pid and wd.phid = x.phid and wd.ch = g.ch and wd.pu = g.pu)
               or app.messaging_number_stopped(x.phid, g.ch))) as n_blocked,
      (select array_agg(g.pu order by g.pu) from grid g where g.ch = 'whatsapp'
        and not exists (select 1 from cur where cur.pid = x.pid and cur.phid = x.phid and cur.ch = g.ch and cur.pu = g.pu and cur.status = 'granted')
        and not exists (select 1 from wd where wd.pid = x.pid and wd.phid = x.phid and wd.ch = g.ch and wd.pu = g.pu)
        and not app.messaging_number_stopped(x.phid, g.ch)) as wa,
      (select array_agg(g.pu order by g.pu) from grid g where g.ch = 'sms'
        and not exists (select 1 from cur where cur.pid = x.pid and cur.phid = x.phid and cur.ch = g.ch and cur.pu = g.pu and cur.status = 'granted')
        and not exists (select 1 from wd where wd.pid = x.pid and wd.phid = x.phid and wd.ch = g.ch and wd.pu = g.pu)
        and not app.messaging_number_stopped(x.phid, g.ch)) as sms,
      coalesce((select h.n from hh_on_phone h where h.phid = x.phid), 0) as n_hh,
      exists (select 1 from public.person_contacts o where o.phone_number_id = x.phid and o.person_id <> x.pid and o.contact_role <> 'own') as mixed_roles,
      exists (select 1 from public.consent_exceptions ce
              where ce.status = 'resolved' and ce.phone_number_id = x.phid and ce.kind in ('relative_number', 'shared_across_households', 'ambiguous')
                and (ce.person_id is null or ce.person_id = x.pid)) as reviewed
    from cand x
  )
  select s.pid, s.hid, s.ref, s.phid, s.e164,
    case
      when s.p_at >= b.cutoff_at or s.dead or (s.phid is not null and s.c_at >= b.cutoff_at) then 'not_eligible'
      when s.phid is null then 'no_phone'
      when s.e164 !~ '^\+[1-9][0-9]{6,14}$' or left(s.e164, length(v_code)) <> v_code then 'invalid_phone'
      when s.n_granted = s.n_total then 'already_consented'
      when s.wa is null and s.sms is null then 'opted_out'
      when s.reviewed then 'exception_resolved'
      when s.role <> 'own' then 'relative_number'
      when s.n_hh > 1 then 'shared_across_households'
      when s.mixed_roles then 'ambiguous'
      else 'grant'
    end,
    s.wa, s.sms, s.n_blocked::int
  from scored s;
end $$;
revoke all on function app.consent_migration_plan(uuid) from public;
grant execute on function app.consent_migration_plan(uuid) to app_api, app_worker;

create function app.consent_migration_hash(p_batch uuid) returns text
language sql stable security definer
set search_path = pg_catalog
as $$
  select encode(sha256(convert_to(coalesce(string_agg(
    pl.out_person::text || '|' || coalesce(pl.out_phone::text, '') || '|' || pl.out_category || '|' ||
    coalesce(array_to_string(pl.out_wa, ','), '') || '|' || coalesce(array_to_string(pl.out_sms, ','), ''),
    E'\n' order by pl.out_person, pl.out_phone), ''), 'UTF8')), 'hex')
  from app.consent_migration_plan(p_batch) pl
$$;
revoke all on function app.consent_migration_hash(uuid) from public;
grant execute on function app.consent_migration_hash(uuid) to app_api, app_worker;

-- ---- the run
create function app.consent_migration_apply(p_batch uuid) returns jsonb
language plpgsql security definer
set search_path = pg_catalog
as $$
declare
  b public.consent_migration_batches%rowtype;
  v_old_user text;
  v_events int;
  v_exceptions int;
  v_on date;
begin
  select * into b from public.consent_migration_batches where id = p_batch for update;
  if not found then raise exception 'consent migration batch not found' using errcode = 'P0002'; end if;
  -- a repeated or retried job: already applied, so this call adds nothing
  if b.status = 'applied' then return jsonb_build_object('events', 0, 'exceptions', 0, 'alreadyApplied', true); end if;
  if b.status <> 'dry_run' or b.run_requested_at is null then
    raise exception 'consent_migration_not_authorized' using errcode = 'P0001';
  end if;
  if app.consent_migration_hash(p_batch) is distinct from b.dry_run_hash then
    raise exception 'dry_run_stale' using errcode = 'P0001';
  end if;
  v_old_user := current_setting('app.user_id', true);
  perform set_config('app.user_id', b.run_requested_by::text, true);
  v_on := coalesce(nullif(b.evidence ->> 'date', '')::date, b.cutoff_at::date);

  with plan as materialized (select * from app.consent_migration_plan(p_batch)),
  ins as (
    insert into public.messaging_consents (country_id, person_id, phone_number_id, status, purposes, channels, source, recorded_by, consented_on, evidence, batch_id)
    select b.country_id, g.out_person, g.out_phone, 'granted', g.purposes, g.channels, 'legacy_consent', b.run_requested_by, v_on, b.evidence, p_batch
    from (
      select out_person, out_phone, out_wa as purposes, array['whatsapp', 'sms']::text[] as channels from plan where out_category = 'grant' and out_wa is not null and out_wa = out_sms
      union all
      select out_person, out_phone, out_wa, array['whatsapp']::text[] from plan where out_category = 'grant' and out_wa is not null and out_wa is distinct from out_sms
      union all
      select out_person, out_phone, out_sms, array['sms']::text[] from plan where out_category = 'grant' and out_sms is not null and out_wa is distinct from out_sms
    ) g
    returning 1
  ),
  exc_person as (
    insert into public.consent_exceptions (country_id, kind, batch_id, person_id, phone_number_id, household_ids, detail)
    select b.country_id, pl.out_category, p_batch, pl.out_person, pl.out_phone, array[pl.out_household],
           jsonb_build_object('e164', pl.out_e164, 'refCode', pl.out_ref, 'cutoff', b.cutoff_at)
    from plan pl
    where pl.out_category in ('relative_number', 'ambiguous')
      and not exists (select 1 from public.consent_exceptions e where e.kind = pl.out_category and e.phone_number_id = pl.out_phone and e.person_id = pl.out_person)
    returning 1
  ),
  exc_shared as (
    insert into public.consent_exceptions (country_id, kind, batch_id, person_id, phone_number_id, household_ids, detail)
    select b.country_id, 'shared_across_households', p_batch, null, pl.out_phone, array_agg(distinct pl.out_household),
           jsonb_build_object('e164', min(pl.out_e164), 'cutoff', b.cutoff_at,
                              'persons', jsonb_agg(jsonb_build_object('personId', pl.out_person, 'householdId', pl.out_household, 'refCode', pl.out_ref) order by pl.out_person))
    from plan pl
    where pl.out_category = 'shared_across_households'
    group by pl.out_phone
    having not exists (select 1 from public.consent_exceptions e where e.kind = 'shared_across_households' and e.phone_number_id = pl.out_phone and e.person_id is null)
    returning 1
  )
  select (select count(*) from ins), (select count(*) from exc_person) + (select count(*) from exc_shared) into v_events, v_exceptions;

  update public.consent_migration_batches set
    status = 'applied', applied_at = now(), applied_by = b.run_requested_by,
    summary = coalesce(summary, '{}'::jsonb) || jsonb_build_object('applied', jsonb_build_object('events', v_events, 'exceptions', v_exceptions, 'at', now()))
  where id = p_batch;
  perform set_config('app.user_id', coalesce(v_old_user, ''), true);
  return jsonb_build_object('events', v_events, 'exceptions', v_exceptions);
end $$;
revoke all on function app.consent_migration_apply(uuid) from public;
grant execute on function app.consent_migration_apply(uuid) to app_worker;

-- ---- consent carried by an import row: whatsapp + sms for the person's own number, for the three purposes an existing
-- beneficiary's evidence can cover, dated by the evidence date the file gave. Never over a withdrawal (a STOP on the number).
create function app.import_consent_grant(p_country uuid, p_person uuid, p_phone uuid, p_on date, p_user uuid, p_import_batch uuid, p_row int)
returns int
language plpgsql security definer
set search_path = pg_catalog
as $$
declare
  v_channels text[];
  v_purposes text[] := array['application_updates', 'digital_id', 'assistance_notifications'];
begin
  if p_on is null or p_on > current_date then raise exception 'import consent date must be a past or present date' using errcode = '22023'; end if;
  select coalesce(array_agg(ch order by ch), '{}') into v_channels
    from unnest(array['sms', 'whatsapp']) ch
   where not app.messaging_number_stopped(p_phone, ch)
     and not exists (select 1 from public.messaging_consents c
                      where c.person_id = p_person and c.phone_number_id = p_phone and c.status = 'withdrawn' and ch = any (c.channels));
  if cardinality(v_channels) = 0 then return 0; end if;
  insert into public.messaging_consents (country_id, person_id, phone_number_id, status, purposes, channels, source, recorded_by, consented_on, evidence)
  values (p_country, p_person, p_phone, 'granted', v_purposes, v_channels, 'import_evidence', p_user, p_on,
          jsonb_build_object('importBatchId', p_import_batch, 'row', p_row));
  return 1;
end $$;
revoke all on function app.import_consent_grant(uuid, uuid, uuid, date, uuid, uuid, int) from public;
grant execute on function app.import_consent_grant(uuid, uuid, uuid, date, uuid, uuid, int) to app_worker;

-- ---- app.import_commit_chunk: 0025 plus the consent step (marked "Task 16")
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
  v_phone uuid;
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

    if exists (select 1 from public.import_rows where batch_id = p_batch and household_key = hk and status = 'error') then
      update public.import_rows set status = 'skipped', messages = messages || array['skipped:household_has_errors']
       where batch_id = p_batch and household_key = hk and status in ('ok', 'duplicate');
      continue;
    end if;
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
        -- Task 16: a row that carries an evidence date records consent for its own number; a row without one records nothing
        if r.raw ->> 'messagingConsent' is not null then
          select id into v_phone from public.phone_numbers where e164 = r.raw ->> 'phone';
          perform app.import_consent_grant(b.country_id, r.person_id, v_phone, (r.raw ->> 'messagingConsent')::date, b.commit_requested_by, b.id, r.row_number);
        end if;
      end if;

      insert into public.zakat_assessments (country_id, person_id, answers, settings_version_id, outcome, reasons, change_reason_kind, change_detail, created_at)
      values (b.country_id, r.person_id, '{"muslim":"unsure","sayyid":"unsure","wealth":null}'::jsonb, v_settings, 'needs_review', array['imported'], 'import', b.id::text, v_t)
      returning id into v_assessment;
      insert into public.zakat_eligibility_determinations (country_id, person_id, status, reason, valid_from, valid_to, assessment_id, settings_version_id)
      values (b.country_id, r.person_id, 'needs_review', 'imported', v_t, null, v_assessment, v_settings);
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
