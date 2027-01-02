-- A distribution's title can hold both names of its program, such as "General Cash – Cancer Patients / <the Arabic name>". The function of
-- 0122 replaced only the English one then, so the Arabic one, which can name an illness, stayed on the family's digital ID and on the
-- printed sheet. Now each name that occurs is replaced by the name for families in its own language. Nothing else changes, and the grants stay.
-- Recovery: forward fix only. To undo, restore app.family_facing_title from 0122.

create or replace function app.family_facing_title(p_title text, p_program uuid) returns text
language sql stable security definer
set search_path = pg_catalog
as $$
  select case
    when p.public_name_en is null then p_title
    when strpos(p_title, p.name_en) > 0 or strpos(p_title, p.name_ar) > 0
      then replace(replace(p_title, p.name_en, p.public_name_en), p.name_ar, p.public_name_ar)
    when p_title ~ '[ء-ي]' then p.public_name_ar
    else p.public_name_en end
  from public.programs p where p.id = p_program
$$;
