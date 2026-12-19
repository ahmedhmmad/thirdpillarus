-- Phase 4b, Task 13: the public application form. The anonymous role app_public still has no privilege on any table: the form's
-- config, its server-side drafts and the daily expiry go through the definer functions below (each pinned to pg_catalog, tables
-- qualified, run as app_owner, which FORCE RLS also binds: hence the one owner policy on messaging_config).
-- A draft lives 7 days from its last successful save (design 12.10). The submit itself runs in the API as the "Public application"
-- system user through the normal intake service; app.public_draft_finish marks the draft submitted inside that same transaction.
-- Recovery: forward fix only. To undo, drop the five functions, the policy and the column in a later migration.

-- the ids of the households a submitted draft made: a second request with the same submit key answers from here
alter table public_drafts add column household_ids uuid[] not null default '{}';

-- the Turnstile site key is public; the definer function below reads only that column
create policy owner_read on messaging_config for select to app_owner using (true);

-- ---- what the page needs to start: the country, whether it takes applications, the paused message, the human-check site key.
-- Unknown code: null (the API answers 404). A country whose settings carry no applicationsOpen key is closed (applications are opt-in).
create function app.public_apply_config(p_code text) returns jsonb
language sql stable security definer
set search_path = pg_catalog
as $$
  select jsonb_build_object(
    'countryId', c.id,
    'code', c.code,
    'nameAr', c.name_ar,
    'nameEn', c.name_en,
    'phoneCode', c.phone_code,
    'familyEmailAllowed', coalesce((c.settings ->> 'familyEmailAllowed')::boolean, false),
    'applicationsOpen', coalesce((c.settings ->> 'applicationsOpen')::boolean, false),
    'pausedMessage', coalesce(c.settings -> 'applicationsPausedMessage', jsonb_build_object('ar', '', 'en', '')),
    'turnstileSiteKey', (select m.turnstile_site_key from public.messaging_config m where m.id = 1))
  from public.countries c
  where c.code = upper(p_code)
$$;
revoke all on function app.public_apply_config(text) from public;
grant execute on function app.public_apply_config(text) to app_public;

-- ---- draft read. state: ok | expired (older than 7 days from the last save) | gone (no such draft in this country) | submitted.
create function app.public_draft_get(p_id uuid, p_country uuid) returns jsonb
language plpgsql stable security definer
set search_path = pg_catalog
as $$
declare
  d record;
begin
  select x.payload, x.last_saved_at, x.submit_key, x.submitted_at, x.household_ids into d
  from public.public_drafts x where x.id = p_id and x.country_id = p_country;
  if not found then
    return jsonb_build_object('state', 'gone');
  end if;
  if d.submitted_at is not null then
    return jsonb_build_object('state', 'submitted', 'submitKey', d.submit_key, 'householdIds', to_jsonb(d.household_ids));
  end if;
  if d.last_saved_at < now() - interval '7 days' then
    return jsonb_build_object('state', 'expired');
  end if;
  return jsonb_build_object('state', 'ok', 'payload', d.payload, 'lastSavedAt', d.last_saved_at);
end $$;
revoke all on function app.public_draft_get(uuid, uuid) from public;
grant execute on function app.public_draft_get(uuid, uuid) to app_public;

-- ---- draft write. A null id starts a draft. Otherwise the draft is updated while it is live; the answer says what happened:
-- saved | expired | gone | submitted. The payload holds sealed ID numbers only (the API seals before calling).
create function app.public_draft_save(p_id uuid, p_country uuid, p_payload jsonb) returns jsonb
language plpgsql security definer
set search_path = pg_catalog
as $$
declare
  d record;
  v_id uuid;
begin
  if jsonb_typeof(p_payload) is distinct from 'object' then
    raise exception 'a draft payload is an object' using errcode = '22023';
  end if;
  if p_id is null then
    insert into public.public_drafts (country_id, payload) values (p_country, p_payload) returning id into v_id;
    return jsonb_build_object('state', 'saved', 'id', v_id);
  end if;
  -- the same lock the submit takes (API: pg_advisory_xact_lock(hashtextextended(<id>, 0))): a save never lands between a submit's read and its finish
  perform pg_advisory_xact_lock(hashtextextended(p_id::text, 0));
  select x.submitted_at, x.last_saved_at into d from public.public_drafts x where x.id = p_id and x.country_id = p_country for update;
  if not found then
    return jsonb_build_object('state', 'gone');
  end if;
  if d.submitted_at is not null then
    return jsonb_build_object('state', 'submitted');
  end if;
  if d.last_saved_at < now() - interval '7 days' then
    return jsonb_build_object('state', 'expired');
  end if;
  update public.public_drafts set payload = p_payload, last_saved_at = now() where id = p_id;
  return jsonb_build_object('state', 'saved', 'id', p_id);
end $$;
revoke all on function app.public_draft_save(uuid, uuid, jsonb) from public;
grant execute on function app.public_draft_save(uuid, uuid, jsonb) to app_public;

-- ---- the submit marks its draft in the same transaction that made the households (called by the API as the system user, whose
-- session is pinned to the draft's country). The answers are no longer needed once the households exist: the payload is emptied.
create function app.public_draft_finish(p_id uuid, p_key text, p_households uuid[]) returns void
language plpgsql security definer
set search_path = pg_catalog
as $$
begin
  update public.public_drafts
  set submit_key = p_key, submitted_at = now(), last_saved_at = now(), household_ids = p_households, payload = '{}'::jsonb
  where id = p_id and submitted_at is null and country_id = any (app.staff_country_ids());
  if not found then
    raise exception 'the draft is not open for submit in this session' using errcode = '55000';
  end if;
end $$;
revoke all on function app.public_draft_finish(uuid, text, uuid[]) from public;
grant execute on function app.public_draft_finish(uuid, text, uuid[]) to app_api;

-- ---- daily expiry (the worker): every draft 7 days past its last save, submitted or not. An invitation that points at one keeps
-- working: only the pointer is cleared (the same link then starts a new draft, design 12.10).
create function app.public_draft_expire() returns integer
language plpgsql security definer
set search_path = pg_catalog
as $$
declare
  v_ids uuid[];
begin
  select coalesce(array_agg(d.id), '{}') into v_ids from public.public_drafts d where d.last_saved_at < now() - interval '7 days';
  if cardinality(v_ids) = 0 then
    return 0;
  end if;
  update public.invitations set draft_id = null where draft_id = any (v_ids);
  delete from public.public_drafts where id = any (v_ids);
  return cardinality(v_ids);
end $$;
revoke all on function app.public_draft_expire() from public;
grant execute on function app.public_draft_expire() to app_worker;
