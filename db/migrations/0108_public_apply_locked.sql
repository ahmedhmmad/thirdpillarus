-- A locked country takes no public applications (design, Country lockdown). The page, the link and an invitation answer exactly as when
-- applications are paused, so nothing tells a family that the country is locked. Same signature and grants as 0067; only applicationsOpen changes.
-- Recovery: forward fix only. To undo, replace the function again with the 0067 body.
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
    'familyEmailAllowed', coalesce((c.settings ->> 'familyEmailAllowed')::boolean, false),
    'applicationsOpen', c.locked_at is null and coalesce((c.settings ->> 'applicationsOpen')::boolean, false),
    'pausedMessage', coalesce(c.settings -> 'applicationsPausedMessage', jsonb_build_object('ar', '', 'en', '')),
    'helpline', nullif(btrim(c.settings ->> 'helpline'), ''),
    'turnstileSiteKey', (select m.turnstile_site_key from public.messaging_config m where m.id = 1))
  from public.countries c
  where c.code = upper(p_code)
$$;
