-- Phase 4b, Task 12: the public (no sign-in) digital family ID. The anonymous role app_public has no privilege on any table: it
-- reaches data only through the two definer functions granted to it below (the card, and the rate counter).
-- Every function is pinned to pg_catalog and qualifies its tables, and runs as app_owner, which FORCE RLS also binds (hence the
-- one owner policy added here, on general documents, for the holder's portrait).
-- Recovery: forward fix only. To undo, drop the three functions and the policy in a later migration.

-- The holder's portrait: the definer functions may read exactly the rows the card's photo needs, no other document: an uploaded
-- image of a general (never medical) document of the portrait type (the type the portrait upload field defaults to).
create policy owner_read_portrait on documents for select to app_owner using (
  area = 'general' and status = 'uploaded' and content_type like 'image/%'
  and document_type_id = (select f.document_type_id from upload_field_defaults f where f.field = 'portrait_photo'));

-- ---- rate counters. Keys are SHA-256 hex digests (of `ip:<ip>`, `token:<hash>` and the like), never a raw address or token.
-- Fixed window: the first hit opens it, later hits count, the window restarts once it has run out. Returns 0 while the count is
-- within the limit, else the seconds until the window ends (at least 1). Refused requests count too.
create function app.public_rate_hit(p_key text, p_window_seconds integer, p_limit integer) returns integer
language plpgsql security definer
set search_path = pg_catalog
as $$
declare
  v_count integer;
  v_start timestamptz;
begin
  if p_key !~ '^[0-9a-f]{64}$' then
    raise exception 'a rate counter key is a SHA-256 digest' using errcode = '22023';
  end if;
  if p_window_seconds < 1 or p_limit < 1 then
    raise exception 'a rate counter needs a window and a limit' using errcode = '22023';
  end if;
  insert into public.rate_counters as c (key, window_start, count) values (p_key, now(), 1)
  on conflict (key) do update set
    window_start = case when c.window_start + make_interval(secs => p_window_seconds) <= now() then now() else c.window_start end,
    count = case when c.window_start + make_interval(secs => p_window_seconds) <= now() then 1 else c.count + 1 end
  returning c.count, c.window_start into v_count, v_start;
  -- housekeeping: now and then drop what has long expired (the worker may delete too)
  if random() < 0.01 then
    delete from public.rate_counters where key in (select r.key from public.rate_counters r where r.window_start < now() - interval '1 day' limit 50);
  end if;
  if v_count <= p_limit then
    return 0;
  end if;
  return greatest(1, ceil(extract(epoch from (v_start + make_interval(secs => p_window_seconds) - now())))::integer);
end $$;
revoke all on function app.public_rate_hit(text, integer, integer) from public;
grant execute on function app.public_rate_hit(text, integer, integer) to app_public;

-- ---- the next distributions of a household (design 12.11). Internal: called by public_digital_id, granted to nobody.
-- Shown only while: the distribution is scheduled; its end, in the country's time zone, has not passed (a distribution with no
-- end time lasts until the end of its day); the household's recipient row is `waiting`; the household is active, and for a
-- zakat-only distribution its recipient is still eligible for zakat on the distribution date (as the scan counts it).
-- The nearest comes first; at most three. A country that hides dates or locations gets neither in the answer.
create function app.public_next_distributions(p_household uuid, p_now timestamptz) returns jsonb
language plpgsql stable security definer
set search_path = pg_catalog
as $$
declare
  v_country uuid;
  v_tz text;
  v_settings jsonb;
  v_status text;
  v_dates boolean;
  v_places boolean;
  v_out jsonb;
begin
  select h.country_id, h.status, c.time_zone, c.settings into v_country, v_status, v_tz, v_settings
  from public.households h join public.countries c on c.id = h.country_id
  where h.id = p_household;
  if not found or v_status not in ('active', 'active_imported') then
    return '[]'::jsonb;
  end if;
  v_dates := coalesce((v_settings #>> '{idDisplay,distributionDates}')::boolean, true);
  v_places := coalesce((v_settings #>> '{idDisplay,distributionLocations}')::boolean, true);

  select coalesce(jsonb_agg(x.item order by x.date, x.start_time nulls first, x.id), '[]'::jsonb) into v_out
  from (
    select * from (
      select distinct on (d.id) d.id, d.date, d.start_time,
        jsonb_strip_nulls(jsonb_build_object(
          'name', d.title,
          'date', case when v_dates then to_char(d.date, 'YYYY-MM-DD') end,
          'start', case when v_dates and d.start_time is not null then to_char(d.start_time, 'HH24:MI') end,
          'end', case when v_dates and d.end_time is not null then to_char(d.end_time, 'HH24:MI') end,
          'location', case when v_places then jsonb_build_object('name', l.name, 'address', l.address) end
        )) as item
      from public.distribution_recipients r
      join public.distributions d on d.id = r.distribution_id and d.country_id = r.country_id
      join public.locations l on l.id = d.location_id and l.country_id = d.country_id
      where r.household_id = p_household and r.country_id = v_country and r.status = 'waiting'
        and d.status = 'scheduled'
        and (case when d.end_time is null then (d.date + 1)::timestamp else (d.date + d.end_time) end) at time zone v_tz > p_now
        and (d.fund_rule <> 'zakat_only' or exists (
          select 1 from public.zakat_eligibility_determinations z
          where z.person_id = (select p.id from public.persons p where p.household_id = r.household_id and p.country_id = r.country_id
                 and (case when r.person_id is not null then p.id = r.person_id else p.role_in_household = 'head' end)
               order by p.created_at, p.id limit 1)
            and z.status = 'eligible'
            and z.valid_from <= d.date::timestamp at time zone v_tz
            and (z.valid_to is null or z.valid_to > d.date::timestamp at time zone v_tz)))
      order by d.id
    ) q
    order by q.date, q.start_time nulls first, q.id
    limit 3
  ) x;
  return v_out;
end $$;
revoke all on function app.public_next_distributions(uuid, timestamptz) from public;

-- ---- the card, at a given time. Internal (granted to nobody): the time is a parameter only so that a test can set the clock; the function
-- the anonymous role may call, public_digital_id(hash), always uses now(). Returns null for an unknown token, a revoked one, one that is not a digital ID, and one of a household that is no
-- longer active: the caller cannot tell them apart (and each costs one lookup by hash). Nothing else is ever read or returned:
-- no ID number, phone number, address, or other household. `photoKey` is the storage key of the holder's portrait (only when the
-- country shows the photo); the API turns it into a short-lived link and never passes the key on.
create function app.public_digital_id_at(p_token_hash bytea, p_now timestamptz) returns jsonb
language plpgsql stable security definer
set search_path = pg_catalog
as $$
declare
  v_card record;
  v_hh record;
  v_c record;
  v_holder record;
  v_head record;
  v_disp jsonb;
  v_size integer;
  v_out jsonb;
  v_photo text;
begin
  select i.household_id, i.country_id, i.holder_person_id, i.holder_role into v_card
  from public.digital_ids i
  where i.token_hash = p_token_hash and i.kind = 'digital' and i.revoked_at is null;
  if not found then
    return null;
  end if;

  select h.id, h.ref_code, h.status, h.approved_at into v_hh
  from public.households h where h.id = v_card.household_id and h.country_id = v_card.country_id;
  if not found or v_hh.status not in ('active', 'active_imported') then
    return null;
  end if;
  select c.code, c.name_ar, c.name_en, c.time_zone, c.settings into v_c from public.countries c where c.id = v_card.country_id;
  v_disp := coalesce(v_c.settings -> 'idDisplay', '{}'::jsonb);

  select p.name_ar, p.name_en into v_holder
  from public.persons p where p.id = v_card.holder_person_id and p.country_id = v_card.country_id;
  select p.name_ar, p.name_en into v_head
  from public.persons p where p.household_id = v_hh.id and p.country_id = v_card.country_id and p.role_in_household = 'head'
  order by p.deceased, p.id::text limit 1;
  select count(*) into v_size from public.persons p where p.household_id = v_hh.id and p.country_id = v_card.country_id and not p.deceased;

  v_out := jsonb_build_object(
    'household', jsonb_build_object(
      'refCode', v_hh.ref_code,
      'displayName', coalesce(v_head.name_ar, v_head.name_en, v_holder.name_ar, v_holder.name_en, ''),
      'size', v_size,
      'country', jsonb_build_object('code', v_c.code, 'nameAr', v_c.name_ar, 'nameEn', v_c.name_en)),
    'holder', jsonb_strip_nulls(jsonb_build_object(
      'name', coalesce(v_holder.name_ar, v_holder.name_en, ''),
      'nameAr', v_holder.name_ar, 'nameEn', v_holder.name_en, 'role', v_card.holder_role)),
    'nextDistributions', app.public_next_distributions(v_hh.id, p_now));

  if coalesce((v_disp ->> 'coveredMembers')::boolean, true) then
    v_out := v_out || jsonb_build_object('members', coalesce((
      select jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
        'nameAr', nullif(split_part(btrim(p.name_ar), ' ', 1), ''), 'nameEn', nullif(split_part(btrim(p.name_en), ' ', 1), ''))) order by p.created_at, p.id)
      from public.persons p
      where p.household_id = v_hh.id and p.country_id = v_card.country_id and not p.deceased and p.id is distinct from v_card.holder_person_id), '[]'::jsonb));
  end if;
  if coalesce((v_disp ->> 'programs')::boolean, true) then
    v_out := v_out || jsonb_build_object('programs', coalesce((
      select jsonb_agg(jsonb_build_object('nameAr', g.name_ar, 'nameEn', g.name_en) order by g.name_en)
      from (select distinct pr.name_ar, pr.name_en from public.enrollments e join public.programs pr on pr.id = e.program_id
            where e.household_id = v_hh.id and e.country_id = v_card.country_id and e.status = 'active') g), '[]'::jsonb));
  end if;
  if coalesce((v_disp ->> 'beneficiarySince')::boolean, true) and v_hh.approved_at is not null then
    v_out := v_out || jsonb_build_object('beneficiarySince', to_char((v_hh.approved_at at time zone v_c.time_zone)::date, 'YYYY-MM-DD'));
  end if;
  if coalesce((v_disp ->> 'photo')::boolean, false) and v_card.holder_person_id is not null then
    select d.s3_key into v_photo
    from public.documents d
    where d.person_id = v_card.holder_person_id and d.country_id = v_card.country_id and d.area = 'general' and d.status = 'uploaded'
      and d.content_type like 'image/%'
      and d.document_type_id = (select f.document_type_id from public.upload_field_defaults f where f.field = 'portrait_photo')
    order by d.uploaded_at desc, d.id limit 1;
    if v_photo is not null then
      v_out := v_out || jsonb_build_object('photoKey', v_photo);
    end if;
  end if;
  return v_out;
end $$;
revoke all on function app.public_digital_id_at(bytea, timestamptz) from public;

-- ---- the card the anonymous role may ask for: the current time, nothing else a caller can choose.
create function app.public_digital_id(p_token_hash bytea) returns jsonb
language sql stable security definer
set search_path = pg_catalog
as $$ select app.public_digital_id_at(p_token_hash, now()) $$;
revoke all on function app.public_digital_id(bytea) from public;
grant execute on function app.public_digital_id(bytea) to app_public;
