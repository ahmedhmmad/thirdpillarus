-- Phase 4b, Task 9: the Messages page shows replies from numbers nobody knows (inbound_messages.country_id is null) to System Admins only.
-- RLS on inbound_messages lets a staff session read only rows of its countries, so a row with no country is invisible to app_api by design.
-- This definer function is the one way to read them, and it checks the caller itself (the session user must hold system_admin), so a country
-- user who calls it gets nothing. Recovery: forward fix only (add-only); drop the function to undo.
create function app.unknown_inbound_messages(p_before bigint, p_limit int)
returns table (id bigint, channel text, from_e164 text, body text, received_at timestamptz)
language sql stable security definer
set search_path = pg_catalog
as $$
  select m.id, m.channel, m.from_e164, m.body, m.received_at
  from public.inbound_messages m
  where m.country_id is null
    and exists (select 1 from public.user_country_roles r where r.user_id = app.setting_uuid('app.user_id') and r.role = 'system_admin')
    and (p_before is null or m.id < p_before)
  order by m.id desc
  limit least(greatest(p_limit, 1), 201)
$$;
revoke all on function app.unknown_inbound_messages(bigint, int) from public;
grant execute on function app.unknown_inbound_messages(bigint, int) to app_api;
