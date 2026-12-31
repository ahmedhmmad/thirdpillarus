-- The public application asks for amounts and shows the wakalah wording (owner's field list, 2026-12-30): its page needs the country's
-- currency and the wording in use, with its version. Same signature and grants as 0108; two keys are added.
-- Recovery: forward fix only. To undo, replace the function again with the 0108 body.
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
    'currency', c.currency,
    'familyEmailAllowed', coalesce((c.settings ->> 'familyEmailAllowed')::boolean, false),
    'applicationsOpen', c.locked_at is null and coalesce((c.settings ->> 'applicationsOpen')::boolean, false),
    'pausedMessage', coalesce(c.settings -> 'applicationsPausedMessage', jsonb_build_object('ar', '', 'en', '')),
    'helpline', nullif(btrim(c.settings ->> 'helpline'), ''),
    'turnstileSiteKey', (select m.turnstile_site_key from public.messaging_config m where m.id = 1),
    'wakalah', (select jsonb_build_object('version', w.label, 'ar', w.text_ar ->> 'statement', 'en', w.text_en ->> 'statement')
                from public.wakalah_wordings w where w.in_use_from <= clock_timestamp() order by w.in_use_from desc limit 1))
  from public.countries c
  where c.code = upper(p_code)
$$;
