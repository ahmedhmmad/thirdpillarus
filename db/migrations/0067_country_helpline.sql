-- Phase 4b, Task 17: the country's helpline (settings.helpline, ruling R9) reaches the public application page, so a family who is
-- turned away (applications paused, a link that no longer works) can be told which number to call. A country without one sends null.
-- Same signature and grants as 0062; the function is replaced, nothing else changes.
-- Recovery: forward fix only. To undo, replace the function again without the 'helpline' line.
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
    'applicationsOpen', coalesce((c.settings ->> 'applicationsOpen')::boolean, false),
    'pausedMessage', coalesce(c.settings -> 'applicationsPausedMessage', jsonb_build_object('ar', '', 'en', '')),
    'helpline', nullif(btrim(c.settings ->> 'helpline'), ''),
    'turnstileSiteKey', (select m.turnstile_site_key from public.messaging_config m where m.id = 1))
  from public.countries c
  where c.code = upper(p_code)
$$;
