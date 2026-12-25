-- Deleting a family's personal data, part 2: the deletion itself (plan of 2026-12-25, sections A.3 to A.5).
-- Rows that only describe the family are deleted. Rows that money or history points to stay, with their personal columns cleared.
-- db/erasure-columns.ts lists every column and what happens to it; its test compares that list with the real schema.
-- Recovery: forward fix only.

-- ---- 1. What must still be deleted outside the database
create table erasure_items (
  id bigint generated always as identity primary key,
  erasure_id uuid not null references erasures (id),
  country_id uuid not null references countries (id),
  kind text not null check (kind in ('file', 'twilio')),
  ref text not null,
  done_at timestamptz,
  attempts integer not null default 0,
  unique (erasure_id, kind, ref)
);
create index erasure_items_open on erasure_items (erasure_id) where done_at is null;
alter table erasure_items enable row level security;
alter table erasure_items force row level security;
create policy worker_all on erasure_items for all to app_worker using (true) with check (true);
create policy owner_all on erasure_items for all to app_owner using (true) with check (true);
create policy country_scope on erasure_items for select to app_api using (country_id = any (((select app.staff_country_ids())::uuid[])));
revoke all on erasure_items from public, app_api, app_worker, app_hooks, app_migrator, app_public;
grant select on erasure_items to app_worker;
grant update (done_at, attempts) on erasure_items to app_worker;
select app.attach_audit('erasure_items', array['ref']);

alter table collection_files add column removed_at timestamptz;

-- ---- 2. The placeholder that stands where a removed number was: a contact is required on messages, invitations and consents
insert into phone_numbers (id, e164) values ('00000000-0000-0000-0000-0000000de1e7', 'removed');

-- ---- 3. The owner may touch what the deletion needs, only while it runs
do $$
declare t text;
begin
  foreach t in array array['persons', 'households', 'person_relations', 'person_contacts', 'household_links', 'home_match_reviews', 'case_notes',
    'call_logs', 'outside_aid_entries', 'medical_needs', 'person_tags', 'person_tag_history', 'program_fit_decisions', 'program_suggestions',
    'program_suggestion_baselines', 'intake_submissions', 'intake_files', 'import_rows', 'invitations', 'review_items', 'assessment_reviews', 'enrollments',
    'zakat_assessments', 'zakat_eligibility_determinations', 'wakalah_authorizations', 'distribution_recipients', 'collection_files', 'digital_ids',
    'documents', 'outbox_messages', 'messaging_consents', 'consent_exceptions', 'inbound_messages', 'inbound_media'] loop
    execute format('create policy erasure on %I for all to app_owner using (app.erasing()) with check (app.erasing())', t);
  end loop;
end $$;

-- ---- 4. Four guards let the deletion change the named columns, and nothing else
create function app.zakat_assessment_guard() returns trigger
language plpgsql set search_path = pg_catalog as $$
begin
  if tg_op = 'UPDATE' and app.erasing() and (to_jsonb(new) - 'answers' - 'change_detail') = (to_jsonb(old) - 'answers' - 'change_detail') then
    return new;
  end if;
  raise exception '% rows are immutable', tg_table_name using errcode = '42501';
end $$;
drop trigger zakat_assessments_guard on zakat_assessments;
create trigger zakat_assessments_guard before update or delete on zakat_assessments for each row execute function app.zakat_assessment_guard();

create or replace function app.messaging_consent_append_only() returns trigger
language plpgsql set search_path = pg_catalog as $$
begin
  if tg_op = 'UPDATE' and app.erasing()
     and (to_jsonb(new) - 'phone_number_id' - 'email' - 'evidence') = (to_jsonb(old) - 'phone_number_id' - 'email' - 'evidence') then
    return new;
  end if;
  raise exception 'messaging consent events are append-only' using errcode = '23514';
end $$;

create or replace function app.collection_file_guard() returns trigger
language plpgsql set search_path = pg_catalog as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'collection files are never deleted' using errcode = '42501';
  end if;
  if (new.collection_id, new.country_id, new.distribution_id, new.kind, new.sha256, new.size, new.content_type, new.s3_key, new.created_at)
     is distinct from (old.collection_id, old.country_id, old.distribution_id, old.kind, old.sha256, old.size, old.content_type, old.s3_key, old.created_at)
     or (old.uploaded_at is not null and new.uploaded_at is distinct from old.uploaded_at) then
    raise exception 'a collection file only changes by being uploaded, once' using errcode = '42501';
  end if;
  if new.removed_at is distinct from old.removed_at and not (app.erasing() and old.removed_at is null and new.kind in ('family_photo', 'document')) then
    raise exception 'only the deletion of a family''s data removes its photos' using errcode = '42501';
  end if;
  return new;
end $$;

create or replace function app.intake_file_guard() returns trigger
language plpgsql set search_path = pg_catalog, pg_temp as $$
begin
  if tg_op = 'DELETE' then
    if app.erasing() and old.kind = 'document' then
      return old;
    end if;
    raise exception 'registration files are never deleted' using errcode = '42501';
  end if;
  if tg_op = 'INSERT' then
    if new.uploaded_at is not null then
      raise exception 'a registration file starts as not uploaded' using errcode = '42501';
    end if;
    return new;
  end if;
  if (to_jsonb(new) - 'uploaded_at') is distinct from (to_jsonb(old) - 'uploaded_at')
     or (old.uploaded_at is not null and new.uploaded_at is distinct from old.uploaded_at) then
    raise exception 'a registration file only changes by being uploaded, once' using errcode = '42501';
  end if;
  return new;
end $$;

-- ---- 5. Nothing personal comes back. TG_ARGV names the columns that hold the household ('h:') or the person ('p:').
create function app.is_erased(p_household uuid, p_person uuid) returns boolean
language sql stable security definer
set search_path = pg_catalog, pg_temp as $$
  select exists (select 1 from public.households h where h.id = p_household and h.erased_at is not null)
      or exists (select 1 from public.persons p join public.households h on h.id = p.household_id where p.id = p_person and h.erased_at is not null)
$$;
-- runs as the writer, so that app.erasing() is true for the deletion only
create function app.refuse_erased() returns trigger
language plpgsql set search_path = pg_catalog as $$
declare
  j jsonb := to_jsonb(new);
  a text;
begin
  if app.erasing() then
    return new;
  end if;
  foreach a in array tg_argv loop
    if app.is_erased(case when left(a, 2) = 'h:' then (j ->> substr(a, 3))::uuid end, case when left(a, 2) = 'p:' then (j ->> substr(a, 3))::uuid end) then
      raise exception 'household_erased: the personal data of this family was deleted' using errcode = 'BR410';
    end if;
  end loop;
  return new;
end $$;

do $$
declare x record;
begin
  for x in select * from (values
    ('persons', '''h:household_id'''), ('person_relations', '''p:person_id'''), ('person_contacts', '''p:person_id'''),
    ('household_links', '''h:household_id'', ''h:linked_household_id'''), ('home_match_reviews', '''h:household_a'', ''h:household_b'''),
    ('case_notes', '''h:household_id'''), ('call_logs', '''h:household_id'''), ('outside_aid_entries', '''h:household_id'''),
    ('medical_needs', '''p:person_id'''), ('person_tags', '''p:person_id'''), ('person_tag_history', '''p:person_id'''),
    ('program_fit_decisions', '''h:household_id'''), ('program_suggestions', '''h:household_id'''), ('program_suggestion_baselines', '''h:household_id'''),
    ('import_rows', '''h:household_id'''), ('documents', '''h:household_id'''), ('zakat_assessments', '''p:person_id'''),
    ('inbound_messages', '''h:household_id''')) v(t, args) loop
    execute format('create trigger refuse_erased before insert or update on %I for each row execute function app.refuse_erased(%s)', x.t, x.args);
  end loop;
  -- existing rows of these change later for good reasons (a revocation, a decision); a new one would bring the family back
  for x in select * from (values ('wakalah_authorizations', '''p:person_id'''), ('enrollments', '''h:household_id'''), ('digital_ids', '''h:household_id''')) v(t, args) loop
    execute format('create trigger refuse_erased before insert on %I for each row execute function app.refuse_erased(%s)', x.t, x.args);
  end loop;
end $$;

-- households: a late duplicate handover still sets collected_twice, so only the cleared columns and the status are guarded
create function app.household_erased_guard() returns trigger
language plpgsql set search_path = pg_catalog as $$
begin
  if new.erased_at is distinct from old.erased_at and not app.erasing() then
    raise exception 'erased_at is set by app.erase_family only' using errcode = '42501';
  end if;
  if old.erased_at is not null
     and (new.address, new.housing, new.head_sort_name, new.family_type, new.status) is distinct from (old.address, old.housing, old.head_sort_name, old.family_type, old.status) then
    raise exception 'household_erased: the personal data of this family was deleted' using errcode = 'BR410';
  end if;
  return new;
end $$;
create trigger households_erased_guard before update on households for each row execute function app.household_erased_guard();

-- A photo a phone sends after the deletion is not kept: false, and if its bytes got through they are put on the list of files to delete.
-- The receipt and the signature still arrive.
create or replace function app.complete_collection_file(p_collection uuid, p_kind text, p_sha256 text, p_size integer) returns boolean
language plpgsql security definer set search_path = pg_catalog as $$
declare
  f public.collection_files;
  v_erasure uuid;
begin
  select * into f from public.collection_files
   where collection_id = p_collection and kind = p_kind and country_id = any (app.staff_country_ids()) for update;
  if not found then
    raise exception 'file_not_expected: collection % declared no % file', p_collection, p_kind using errcode = 'BR409';
  end if;
  if p_kind in ('family_photo', 'document') then
    select e.id into v_erasure from public.collection_events c join public.erasures e on e.household_id = c.household_id and e.status in ('finishing', 'done') where c.id = p_collection;
    if found then
      insert into public.erasure_items (erasure_id, country_id, kind, ref) values (v_erasure, f.country_id, 'file', f.s3_key)
        on conflict (erasure_id, kind, ref) do update set done_at = null, attempts = 0;
      update public.erasures set status = 'finishing', done_at = null where id = v_erasure and status = 'done';
      return false;
    end if;
  end if;
  if f.sha256 <> p_sha256 or f.size <> p_size then
    raise exception 'file_mismatch: the stored % does not match what the collection declared', p_kind using errcode = 'BR409';
  end if;
  if f.uploaded_at is null then
    update public.collection_files set uploaded_at = now() where collection_id = p_collection and kind = p_kind;
  end if;
  return true;
end $$;

-- ---- 6. The nightly jobs leave erased families out
create or replace function app.retag_households(p_after uuid, p_limit integer) returns setof uuid
language sql stable security definer set search_path = pg_catalog as $$
  select h.id from public.households h where (p_after is null or h.id > p_after) and h.erased_at is null order by h.id limit p_limit
$$;
CREATE OR REPLACE FUNCTION app.recheck_candidates(p_country uuid)
 RETURNS TABLE(person_id uuid, country_id uuid, household_id uuid, role_in_household text, age integer, family_type text, notify_user_id uuid, answers jsonb, determination_id uuid, det_status text, det_reason text, relations jsonb, father_sayyid text, head_fallback_id uuid)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog'
AS $function$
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
  where not p.deceased and h.erased_at is null and (p_country is null or p.country_id = p_country)
  order by p.country_id, p.created_at, p.id
$function$;
CREATE OR REPLACE FUNCTION app.mark_expired_for_review()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog'
AS $function$
declare v_n integer;
begin
  with expired as (
    select p.id as person_id, p.household_id, p.country_id, l.assessment_id
    from public.persons p
    join lateral (select d.assessment_id, d.valid_to from public.zakat_eligibility_determinations d
                   where d.person_id = p.id order by d.valid_from desc, d.created_at desc, d.id limit 1) l on true
    where not p.deceased and not exists (select 1 from public.households h where h.id = p.household_id and h.erased_at is not null)
      and l.valid_to is not null and l.valid_to <= now()
      and not exists (select 1 from public.review_items r where r.person_id = p.id and r.kind = 'zakat_review' and r.status = 'open')
  ), ins as (
    insert into public.review_items (country_id, kind, household_id, person_id, assessment_id)
    select country_id, 'zakat_review', household_id, person_id, assessment_id from expired
    on conflict do nothing
    returning 1
  )
  select count(*) into v_n from ins;
  return v_n;
end $function$;

-- ---- 7. The check: every column the deletion clears and that still holds something, as table.column
create function app.erasure_leftovers(p_household uuid) returns setof text
language sql stable security definer
set search_path = pg_catalog, pg_temp as $$
  with h as (select * from public.households where id = p_household),
       p as (select * from public.persons where household_id = p_household)
  select 'households.address' from h where address is not null
  union all select 'households.housing' from h where housing is not null
  union all select 'households.head_sort_name' from h where head_sort_name is not null
  union all select 'households.family_type' from h where family_type is not null
  union all select 'persons.name_ar' from p where name_ar is distinct from 'محذوف'
  union all select 'persons.name_en' from p where name_en is distinct from 'Removed'
  union all select 'persons.dob' from p where dob is not null
  union all select 'persons.gender' from p where gender is not null
  union all select 'persons.marital_status' from p where marital_status is not null
  union all select 'persons.id_number' from p where id_number_enc is not null or id_last4 is not null or id_hmac is not null
  union all select 'persons.photo_document_id' from p where photo_document_id is not null
  union all select 'persons.details' from p where coalesce(details, '{}') - 'consent' <> '{}'
  union all select 'person_relations' from public.person_relations r where r.person_id in (select id from p)
  union all select 'person_contacts' from public.person_contacts r where r.person_id in (select id from p)
  union all select 'household_links' from public.household_links r where p_household in (r.household_id, r.linked_household_id)
  union all select 'home_match_reviews' from public.home_match_reviews r where p_household in (r.household_a, r.household_b)
  union all select 'case_notes' from public.case_notes r where r.household_id = p_household
  union all select 'call_logs' from public.call_logs r where r.household_id = p_household
  union all select 'outside_aid_entries' from public.outside_aid_entries r where r.household_id = p_household
  union all select 'medical_needs' from public.medical_needs r where r.person_id in (select id from p)
  union all select 'person_tags' from public.person_tags r where r.person_id in (select id from p)
  union all select 'person_tag_history' from public.person_tag_history r where r.person_id in (select id from p)
  union all select 'program_fit_decisions' from public.program_fit_decisions r where r.household_id = p_household
  union all select 'program_suggestions' from public.program_suggestions r where r.household_id = p_household
  union all select 'program_suggestion_baselines' from public.program_suggestion_baselines r where r.household_id = p_household
  union all select 'intake_submissions.payload' from public.intake_submissions r where p_household = any (r.household_ids) and r.payload <> '{}'
  union all select 'intake_files' from public.intake_files r where r.person_id in (select id from p) and r.kind = 'document'
  union all select 'import_rows' from public.import_rows r where r.household_id = p_household or r.person_id in (select id from p)
  union all select 'invitations' from public.invitations r where p_household = any (r.household_ids)
      and (r.name <> '-' or r.phone_number_id <> '00000000-0000-0000-0000-0000000de1e7' or r.email <> 'removed@invalid' or r.token_ciphertext is not null or r.cancel_reason <> '-')
  union all select 'review_items' from public.review_items r where r.household_id = p_household
      and (r.status = 'open' or r.note is not null or r.decision ?| array['comment', 'note'] or (r.kind = 'zakat_review' and r.decision ? 'reason'))
  union all select 'assessment_reviews.reason' from public.assessment_reviews r where r.person_id in (select id from p) and r.reason <> '-'
  union all select 'enrollments' from public.enrollments r where r.household_id = p_household and r.status in ('active', 'waiting_list')
  union all select 'zakat_assessments' from public.zakat_assessments r where r.person_id in (select id from p) and (r.answers - 'sayyid' <> '{}' or r.change_detail is not null)
  union all select 'zakat_eligibility_determinations' from public.zakat_eligibility_determinations r where r.person_id in (select id from p) and (r.valid_to is null or r.valid_to > greatest(now(), r.valid_from))
  union all select 'wakalah_authorizations' from public.wakalah_authorizations r where r.person_id in (select id from p) and r.revoked_at is null
  union all select 'distribution_recipients' from public.distribution_recipients r where r.household_id = p_household and (r.override_note is not null or r.denied_reason <> '-')
  union all select 'collection_files' from public.collection_files f join public.collection_events c on c.id = f.collection_id
      where c.household_id = p_household and f.kind in ('family_photo', 'document') and f.removed_at is null
  union all select 'digital_ids' from public.digital_ids r where r.household_id = p_household and r.revoked_at is null
  union all select 'documents' from public.documents r where r.household_id = p_household
      and not exists (select 1 from public.assistance_events e where e.proof_document_id = r.id)
  union all select 'outbox_messages' from public.outbox_messages r
      where (r.household_id = p_household or r.invitation_id in (select i.id from public.invitations i where p_household = any (i.household_ids)))
        and (r.status = 'queued' or r.phone_number_id <> '00000000-0000-0000-0000-0000000de1e7' or r.email <> 'removed@invalid' or r.vars <> '{}' or r.body <> '-' or r.last_error is not null)
  union all select 'messaging_consents' from public.messaging_consents r where r.person_id in (select id from p)
      and (r.phone_number_id <> '00000000-0000-0000-0000-0000000de1e7' or r.email <> 'removed@invalid' or r.evidence is not null)
  union all select 'consent_exceptions' from public.consent_exceptions r where p_household = any (r.household_ids) or r.person_id in (select id from p)
  union all select 'inbound_messages' from public.inbound_messages r where r.household_id = p_household or r.person_id in (select id from p)
$$;

-- ---- 8. The deletion. One transaction: all of it or nothing.
-- Answers {"result": "erased" | "blocked" | "later" | "skipped"}: blocked = something was left unsettled since the request;
-- later = a message to the family is on its way, so its Twilio record is not known yet; skipped = not due, cancelled or already done.
create function app.erase_family(p_erasure uuid) returns jsonb
language plpgsql security definer
set search_path = pg_catalog, pg_temp as $$
declare
  c_phone constant uuid := '00000000-0000-0000-0000-0000000de1e7';
  c_email constant text := 'removed@invalid';
  -- who revokes a card or a wakalah when nobody asked: the non-login system user of 0055
  c_system constant uuid := '00000000-0000-0000-0000-00000000b4b0';
  e public.erasures;
  hh uuid;
  people uuid[];
  invited uuid[];
  phones uuid[];
  gone_phones uuid[];
  gone_numbers text[];
  proofs uuid[];
  blockers text[];
  n bigint;
  v_counts jsonb := '{}';
  left_over text[];
  v_status text;
begin
  select x.* into e from public.erasures x where x.id = p_erasure for update;
  if not found or e.status <> 'waiting' or e.run_after > now() then
    return jsonb_build_object('result', 'skipped');
  end if;
  hh := e.household_id;
  perform 1 from public.households h where h.id = hh for update;
  -- an old rejected application that was opened again meanwhile is not rejected any more
  if e.reason = 'rejected' and exists (select 1 from public.households h where h.id = hh and h.status <> 'denied') then
    update public.erasures set status = 'cancelled', cancelled_at = now() where id = p_erasure;
    return jsonb_build_object('result', 'skipped');
  end if;
  perform 1 from public.persons p where p.household_id = hh order by p.id for no key update;
  select coalesce(array_agg(p.id), '{}') into people from public.persons p where p.household_id = hh;
  perform 1 from public.ledger_accounts a where a.person_id = any (people) order by a.id for no key update;

  select coalesce(array_agg(i.id), '{}') into invited from public.invitations i where hh = any (i.household_ids);
  if exists (select 1 from public.outbox_messages o where (o.household_id = hh or o.invitation_id = any (invited)) and o.status in ('processing', 'awaiting_investigation')) then
    return jsonb_build_object('result', 'later');
  end if;
  select coalesce(array_agg(b.code order by b.code), '{}') into blockers from app.erasure_blockers_internal(hh) b;
  if cardinality(blockers) > 0 then
    update public.erasures set blocked_by = blockers where id = p_erasure and blocked_by is distinct from blockers;
    return jsonb_build_object('result', 'blocked', 'blockers', to_jsonb(blockers));
  end if;

  perform set_config('app.erasing', 'on', true);

  -- The family's numbers. One that another family uses in any record stays, and so do the rows that hold only the number.
  select coalesce(array_agg(distinct x.id), '{}') into phones from (
    select c.phone_number_id as id from public.person_contacts c where c.person_id = any (people)
    union select o.phone_number_id from public.outbox_messages o where o.household_id = hh or o.invitation_id = any (invited)
    union select i.phone_number_id from public.invitations i where i.id = any (invited)
    union select m.phone_number_id from public.messaging_consents m where m.person_id = any (people)) x
   where x.id is not null and x.id <> c_phone;
  select coalesce(array_agg(x), '{}') into gone_phones from unnest(phones) x
   where not exists (select 1 from public.person_contacts c where c.phone_number_id = x and c.person_id <> all (people))
     and not exists (select 1 from public.outbox_messages o where o.phone_number_id = x and o.household_id <> hh)
     and not exists (select 1 from public.messaging_consents m where m.phone_number_id = x and m.person_id <> all (people))
     and not exists (select 1 from public.consent_exceptions q where q.phone_number_id = x
                      and (q.person_id <> all (people) or exists (select 1 from unnest(q.household_ids) o(id) where o.id <> hh)
                        or exists (select 1 from jsonb_array_elements_text(coalesce(q.detail -> 'personIds', '[]')) o(id) where o.id::uuid <> all (people))))
     and not exists (select 1 from public.invitations i where i.phone_number_id = x and i.id <> all (invited)
                      and (i.household_ids <> '{}' or i.status not in ('failed', 'expired', 'cancelled')));
  select coalesce(array_agg(p.e164), '{}') into gone_numbers from public.phone_numbers p where p.id = any (gone_phones);
  -- old invitations to a number that goes, which led to no application, were to this family
  invited := invited || coalesce((select array_agg(i.id) from public.invitations i where i.phone_number_id = any (gone_phones) and i.id <> all (invited)), '{}');
  if exists (select 1 from public.outbox_messages o where o.invitation_id = any (invited) and o.status in ('processing', 'awaiting_investigation')) then
    perform set_config('app.erasing', 'off', true);
    return jsonb_build_object('result', 'later');
  end if;
  select coalesce(array_agg(distinct a.proof_document_id), '{}') into proofs from public.assistance_events a
    join public.documents d on d.id = a.proof_document_id where d.household_id = hh;

  -- What must go outside the database, noted before its rows go.
  insert into public.erasure_items (erasure_id, country_id, kind, ref)
  select p_erasure, e.country_id, x.kind, x.ref from (
    select 'file' as kind, d.s3_key as ref from public.documents d where d.household_id = hh and d.id <> all (proofs)
    -- the small copy of a photo that the phone packages use (apps/api thumbnailKey); it may not exist, and deleting nothing is fine
    union select 'file', 'thumbnails/' || d.id || '-96.jpg' from public.documents d where d.household_id = hh and d.content_type like 'image/%'
    union select 'file', f.s3_key from public.intake_files f where f.person_id = any (people) and f.kind = 'document'
      and not exists (select 1 from public.documents d where d.s3_key = f.s3_key and d.id = any (proofs))
    union select 'file', f.s3_key from public.collection_files f join public.collection_events c on c.id = f.collection_id
      where c.household_id = hh and f.kind in ('family_photo', 'document')
    union select 'file', m.s3_key from public.inbound_media m join public.inbound_messages i on i.id = m.inbound_id
      where i.household_id = hh or i.person_id = any (people) or (i.household_id is null and i.from_e164 = any (gone_numbers))
    union select 'twilio', i.sid from public.inbound_messages i
      where i.household_id = hh or i.person_id = any (people) or (i.household_id is null and i.from_e164 = any (gone_numbers))
    union select 'twilio', o.provider_id from public.outbox_messages o
      where (o.household_id = hh or o.invitation_id = any (invited)) and o.channel in ('whatsapp', 'sms')) x
   where x.ref is not null;

  -- Ties to other families first: a deleted link empties link_id, which a linked review may not have.
  delete from public.home_match_reviews r where hh in (r.household_a, r.household_b); get diagnostics n = row_count; v_counts := v_counts || jsonb_build_object('home_match_reviews', n);
  delete from public.household_links l where hh in (l.household_id, l.linked_household_id); get diagnostics n = row_count; v_counts := v_counts || jsonb_build_object('household_links', n);

  delete from public.person_relations r where r.person_id = any (people); get diagnostics n = row_count; v_counts := v_counts || jsonb_build_object('person_relations', n);
  delete from public.person_contacts r where r.person_id = any (people); get diagnostics n = row_count; v_counts := v_counts || jsonb_build_object('person_contacts', n);
  delete from public.case_notes r where r.household_id = hh; get diagnostics n = row_count; v_counts := v_counts || jsonb_build_object('case_notes', n);
  delete from public.call_logs r where r.household_id = hh; get diagnostics n = row_count; v_counts := v_counts || jsonb_build_object('call_logs', n);
  delete from public.outside_aid_entries r where r.household_id = hh; get diagnostics n = row_count; v_counts := v_counts || jsonb_build_object('outside_aid_entries', n);
  delete from public.medical_needs r where r.person_id = any (people); get diagnostics n = row_count; v_counts := v_counts || jsonb_build_object('medical_needs', n);
  delete from public.person_tags r where r.person_id = any (people);
  delete from public.person_tag_history r where r.person_id = any (people);
  delete from public.program_fit_decisions r where r.household_id = hh;
  delete from public.program_suggestions r where r.household_id = hh;
  delete from public.program_suggestion_baselines r where r.household_id = hh;

  -- Applications, imports and reviews
  update public.intake_submissions s set payload = '{}' where hh = any (s.household_ids) and s.payload <> '{}'; get diagnostics n = row_count; v_counts := v_counts || jsonb_build_object('intake_submissions', n);
  delete from public.intake_files f where f.person_id = any (people) and f.kind = 'document';
  delete from public.import_rows r where r.household_id = hh or r.person_id = any (people); get diagnostics n = row_count; v_counts := v_counts || jsonb_build_object('import_rows', n);
  update public.invitations i set name = '-', phone_number_id = case when i.phone_number_id is null then null else c_phone end,
         email = case when i.email is null then null else c_email end, token_ciphertext = null, cancel_reason = case when i.cancel_reason is null then null else '-' end
   where i.id = any (invited); get diagnostics n = row_count; v_counts := v_counts || jsonb_build_object('invitations', n);
  -- of a decision only its outcome stays; the reason of a zakat review is written text, the other reasons are codes
  update public.review_items r set note = null, status = 'done', decided_at = coalesce(r.decided_at, now()),
         decision = case when r.status = 'open' then '{"auto": "data_erased"}'::jsonb else (
           select jsonb_object_agg(k.key, k.value) from jsonb_each(r.decision) k
            where k.key in ('decision', 'programIds', 'meeting', 'visitedOn', 'outcome', 'auto', 'assessmentId', 'handled', 'call', 'reviewed', 'result')
               or (k.key = 'reason' and r.kind <> 'zakat_review')) end
   where r.household_id = hh; get diagnostics n = row_count; v_counts := v_counts || jsonb_build_object('review_items', n);
  update public.assessment_reviews r set reason = '-' where r.person_id = any (people);
  update public.enrollments r set status = 'ended' where r.household_id = hh and r.status in ('active', 'waiting_list');

  -- Zakat. The father's lineage stays for a child in another family: that child's result depends on it.
  update public.zakat_assessments z set change_detail = null, answers = case
           when z.answers ? 'sayyid' and exists (
             select 1 from public.person_relations r join public.persons ch on ch.id = r.person_id
              where r.related_person_id = z.person_id and r.relation = 'father' and ch.household_id <> hh)
           then jsonb_build_object('sayyid', z.answers -> 'sayyid') else '{}'::jsonb end
   where z.person_id = any (people); get diagnostics n = row_count; v_counts := v_counts || jsonb_build_object('zakat_assessments', n);
  update public.zakat_eligibility_determinations d set valid_to = greatest(now(), d.valid_from)
   where d.person_id = any (people) and (d.valid_to is null or d.valid_to > greatest(now(), d.valid_from));
  update public.wakalah_authorizations w set revoked_at = now(), revoked_by = coalesce(e.requested_by, c_system), revoke_reason = 'data_erased'
   where w.person_id = any (people) and w.revoked_at is null; get diagnostics n = row_count; v_counts := v_counts || jsonb_build_object('wakalah_revoked', n);

  -- Distributions and cards
  update public.distribution_recipients r set override_note = null, denied_reason = case when r.denied_reason is null then null else '-' end
   where r.household_id = hh and (r.override_note is not null or r.denied_reason is not null);
  update public.collection_files f set removed_at = now() from public.collection_events c
   where c.id = f.collection_id and c.household_id = hh and f.kind in ('family_photo', 'document') and f.removed_at is null; get diagnostics n = row_count; v_counts := v_counts || jsonb_build_object('collection_photos', n);
  update public.digital_ids d set revoked_at = now(), revoked_by = coalesce(e.requested_by, c_system), revoke_reason = 'data_erased'
   where d.household_id = hh and d.revoked_at is null; get diagnostics n = row_count; v_counts := v_counts || jsonb_build_object('cards_revoked', n);

  -- Documents
  update public.persons p set photo_document_id = null where p.household_id = hh and p.photo_document_id is not null;
  delete from public.documents d where d.household_id = hh and d.id <> all (proofs); get diagnostics n = row_count; v_counts := v_counts || jsonb_build_object('documents', n);

  -- Messages
  update public.outbox_messages o set status = case when o.status = 'queued' then 'suppressed' else o.status end,
         suppress_reason = case when o.status = 'queued' then 'data_erased' else o.suppress_reason end,
         phone_number_id = case when o.phone_number_id is null then null else c_phone end, email = case when o.email is null then null else c_email end,
         vars = '{}', body = case when o.body is null then null else '-' end, last_error = null
   where o.household_id = hh or o.invitation_id = any (invited); get diagnostics n = row_count; v_counts := v_counts || jsonb_build_object('outbox_messages', n);
  update public.messaging_consents m set phone_number_id = case when m.phone_number_id is null then null else c_phone end,
         email = case when m.email is null then null else c_email end, evidence = null
   where m.person_id = any (people) or m.invitation_id = any (invited) or (m.person_id is null and m.phone_number_id = any (gone_phones));
  get diagnostics n = row_count; v_counts := v_counts || jsonb_build_object('messaging_consents', n);
  -- a follow-up item shared with another family loses this family; one about this family only is deleted
  update public.consent_exceptions q set household_ids = array_remove(q.household_ids, hh),
         person_id = case when q.person_id = any (people) then null else q.person_id end,
         detail = q.detail
           || case when q.detail ? 'persons' then jsonb_build_object('persons', coalesce((select jsonb_agg(x) from jsonb_array_elements(q.detail -> 'persons') x where (x ->> 'personId')::uuid <> all (people)), '[]')) else '{}' end
           || case when q.detail ? 'personIds' then jsonb_build_object('personIds', coalesce((select jsonb_agg(x) from jsonb_array_elements_text(q.detail -> 'personIds') x where x::uuid <> all (people)), '[]')) else '{}' end
   where (hh = any (q.household_ids) or exists (select 1 from jsonb_array_elements_text(coalesce(q.detail -> 'personIds', '[]')) x where x::uuid = any (people)))
     and (exists (select 1 from unnest(q.household_ids) o(id) where o.id <> hh)
       or exists (select 1 from jsonb_array_elements_text(coalesce(q.detail -> 'personIds', '[]')) x where x::uuid <> all (people)));
  delete from public.consent_exceptions q where hh = any (q.household_ids) or q.person_id = any (people) or q.phone_number_id = any (gone_phones)
      or exists (select 1 from jsonb_array_elements_text(coalesce(q.detail -> 'personIds', '[]')) x where x::uuid = any (people));
  delete from public.inbound_media m using public.inbound_messages i
   where i.id = m.inbound_id and (i.household_id = hh or i.person_id = any (people) or (i.household_id is null and i.from_e164 = any (gone_numbers)));
  delete from public.inbound_messages i where i.household_id = hh or i.person_id = any (people) or (i.household_id is null and i.from_e164 = any (gone_numbers));
  get diagnostics n = row_count; v_counts := v_counts || jsonb_build_object('inbound_messages', n);
  delete from public.phone_numbers p where p.id = any (gone_phones); get diagnostics n = row_count; v_counts := v_counts || jsonb_build_object('phone_numbers', n);

  -- The people, then the household: a trigger copies the head's new name into head_sort_name.
  update public.persons p set name_ar = 'محذوف', name_en = 'Removed', dob = null, gender = null, marital_status = null, id_number_enc = null, id_last4 = null, id_hmac = null,
         details = case when p.details ? 'consent' then jsonb_build_object('consent', p.details -> 'consent') end
   where p.household_id = hh; get diagnostics n = row_count; v_counts := v_counts || jsonb_build_object('persons', n);
  update public.households h set address = null, housing = null, head_sort_name = null, family_type = null, status = 'inactive' where h.id = hh;

  select array_agg(distinct x) into left_over from app.erasure_leftovers(hh) x;
  if left_over is not null then
    raise exception 'erasure_leftovers: %', array_to_string(left_over, ', ') using errcode = 'BR422';
  end if;
  update public.households h set erased_at = now() where h.id = hh;
  perform set_config('app.erasing', 'off', true);

  v_status := case when exists (select 1 from public.erasure_items i where i.erasure_id = p_erasure and i.done_at is null) then 'finishing' else 'done' end;
  update public.erasures set status = v_status, erased_at = now(), done_at = case when v_status = 'done' then now() end, blocked_by = '{}', counts = v_counts where id = p_erasure;
  perform app.audit_business('family_erased', null, jsonb_build_object('countryId', e.country_id, 'householdId', hh, 'erasureId', p_erasure,
    'reason', e.reason, 'requestedBy', e.requested_by, 'requestedAt', e.requested_at, 'counts', v_counts));
  return jsonb_build_object('result', 'erased', 'counts', v_counts);
end $$;

revoke all on function app.zakat_assessment_guard(), app.is_erased(uuid, uuid), app.refuse_erased(), app.household_erased_guard(), app.erasure_leftovers(uuid), app.erase_family(uuid) from public;
grant execute on function app.erase_family(uuid) to app_worker;
grant execute on function app.is_erased(uuid, uuid) to app_api, app_worker, app_public, app_hooks;
