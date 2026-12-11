-- Arabic/Latin name normalization used by every name search and duplicate match (design section 8).
-- pg_trgm backs the trigram indexes built on normalize_name() in later migrations.
create extension if not exists pg_trgm;

-- Steps, in order:
--  1. letter folding: alef forms -> ا, ة -> ه, ى/ی -> ي, ؤ -> و, ئ -> ي, ک -> ك
--  2. remove diacritics (U+064B-0652, U+0670) and tatweel (U+0640)
--  3. lowercase Latin, trim and collapse whitespace
--  4. join "عبد" to the next word ("عبد الله" -> "عبدالله")
--  5. drop a leading "ال" from each word longer than 3 letters (after step 4, so عبدالله keeps its ال)
create function app.normalize_name(t text) returns text
language sql immutable parallel safe
as $$
  select btrim(regexp_replace(
    regexp_replace(
      regexp_replace(
        regexp_replace(
          lower(translate(t, 'أإآٱةىیؤئک', 'ااااهييويك')),
          '[ًٌٍَُِّْٰـ]', '', 'g'),
        '\s+', ' ', 'g'),
      '(^|\s)عبد\s+', '\1عبد', 'g'),
    '(^|\s)ال(\S{2,})', '\1\2', 'g'))
$$;

revoke all on function app.normalize_name(text) from public;
grant execute on function app.normalize_name(text) to app_api, app_worker, app_hooks, app_public, app_migrator;
