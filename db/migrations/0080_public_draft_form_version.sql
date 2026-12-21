-- Phase 5a, Task 4: a public draft keeps the form version the page loaded (public_drafts.form_version, migration 0079).
--   * app.public_draft_save takes the version and writes it only when it starts a draft: a draft keeps the version it started on.
--     The API checks first that the version is a published or archived version of the draft's country.
--   * app.public_draft_get returns it (formVersion; null for a draft from before this feature, which uses no overrides).
-- Recovery: forward fix only. To undo, restore the 0062 bodies of both functions in a later migration.

drop function app.public_draft_save(uuid, uuid, jsonb);
create function app.public_draft_save(p_id uuid, p_country uuid, p_payload jsonb, p_form_version int default null) returns jsonb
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
    insert into public.public_drafts (country_id, payload, form_version) values (p_country, p_payload, p_form_version) returning id into v_id;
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
revoke all on function app.public_draft_save(uuid, uuid, jsonb, int) from public;
grant execute on function app.public_draft_save(uuid, uuid, jsonb, int) to app_public;

create or replace function app.public_draft_get(p_id uuid, p_country uuid) returns jsonb
language plpgsql stable security definer
set search_path = pg_catalog
as $$
declare
  d record;
begin
  select x.payload, x.last_saved_at, x.submit_key, x.submitted_at, x.household_ids, x.form_version into d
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
  return jsonb_build_object('state', 'ok', 'payload', d.payload, 'lastSavedAt', d.last_saved_at, 'formVersion', d.form_version);
end $$;
