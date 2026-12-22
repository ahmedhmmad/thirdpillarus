-- Phase 4c, Task 8: pictures, PDFs and voice notes in a family's reply are copied to the documents (files) bucket and then deleted from Twilio.
--   * inbound_media: one row per attachment (n = Twilio's MediaUrl<n>) of one inbound row. Kept: s3_key `inbound/<inbound id>/<n>` (no country
--     in the path). Not kept: `refused` says why (type not allowed, or over 10 MB); it is still deleted from Twilio.
--   * country_id copies the inbound row's: RLS reads like inbound_messages (a country's staff), a null country only through the definer
--     function below, for System Admins (as 0060).
--   * The worker cannot read inbound_messages (0059): it finds the rows of a SID and records what it did through definer functions.
-- Recovery: forward fix only (add-only). The table starts empty.

create table inbound_media (
  id bigint generated always as identity primary key,
  inbound_id bigint not null references inbound_messages (id),
  n int not null check (n between 0 and 9),
  country_id uuid references countries (id),
  s3_key text,
  content_type text not null check (length(content_type) <= 100),
  size_bytes bigint,
  refused text check (refused in ('type', 'size')),
  created_at timestamptz not null default now(),
  unique (inbound_id, n),
  check ((s3_key is null) = (refused is not null))
);
alter table inbound_media enable row level security;
alter table inbound_media force row level security;
create policy country_scope on inbound_media for select to app_api
  using (country_id = any (((select app.staff_country_ids())::uuid[])));
create policy owner_all on inbound_media for all to app_owner using (true) with check (true);
revoke all on inbound_media from public, app_hooks, app_migrator, app_public, app_worker;
grant select on inbound_media to app_api;

-- The worker: the inbound rows of a SID (one per country of the number) and whether attachment n of each is already recorded.
create function app.inbound_media_targets(p_sid text, p_n int)
returns table (inbound_id bigint, done boolean)
language sql stable security definer
set search_path = pg_catalog
as $$
  select m.id, exists (select 1 from public.inbound_media x where x.inbound_id = m.id and x.n = p_n)
  from public.inbound_messages m where m.sid = p_sid order by m.id
$$;
revoke all on function app.inbound_media_targets(text, int) from public;
grant execute on function app.inbound_media_targets(text, int) to app_worker;

-- The worker records one attachment after the S3 write (or a refusal); a retry adds nothing.
create function app.record_inbound_media(p_inbound bigint, p_n int, p_key text, p_type text, p_size bigint, p_refused text) returns void
language sql security definer
set search_path = pg_catalog
as $$
  insert into public.inbound_media (inbound_id, n, country_id, s3_key, content_type, size_bytes, refused)
  select m.id, p_n, m.country_id, p_key, left(p_type, 100), p_size, p_refused from public.inbound_messages m where m.id = p_inbound
  on conflict (inbound_id, n) do nothing
$$;
revoke all on function app.record_inbound_media(bigint, int, text, text, bigint, text) from public;
grant execute on function app.record_inbound_media(bigint, int, text, text, bigint, text) to app_worker;

-- An attachment of a reply from a number nobody knows: System Admins only (the caller is checked here, as in 0060).
create function app.unknown_inbound_media(p_id bigint)
returns table (s3_key text, content_type text, refused text)
language sql stable security definer
set search_path = pg_catalog
as $$
  select x.s3_key, x.content_type, x.refused from public.inbound_media x
  where x.id = p_id and x.country_id is null
    and exists (select 1 from public.user_country_roles r where r.user_id = app.setting_uuid('app.user_id') and r.role = 'system_admin')
$$;
revoke all on function app.unknown_inbound_media(bigint) from public;
grant execute on function app.unknown_inbound_media(bigint) to app_api;
