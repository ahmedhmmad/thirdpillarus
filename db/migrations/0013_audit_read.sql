-- Reads for GET /api/audit. audit_log has no RLS and app_api has no privileges on it, so the API
-- reads it only through this definer function, which takes the caller's already-decided scope:
--   p_all = true  -> every row (system admins)
--   otherwise     -> only rows attributable to one of p_countries. A row is attributable when it
--                    is a countries row itself, or its before/after carries country_id, or its
--                    business context carries countryId. Rows with no country (users, programs)
--                    are therefore admin-only.
-- Keyset pagination on the bigserial id, newest first.
create function app.audit_read(p_all boolean, p_countries uuid[], p_before bigint, p_limit integer)
returns table (
  id bigint, at timestamptz, table_name text, row_id text, action text, before jsonb, after jsonb,
  changed_fields text[], user_id uuid, request_id text, kind text, reason text, context jsonb
)
language sql stable security definer
set search_path = pg_catalog, public
as $$
  select a.id, a.at, a.table_name, a.row_id, a.action, a.before, a.after, a.changed_fields,
         a.user_id, a.request_id, a.kind, a.reason, a.context
  from public.audit_log a
  where (p_before is null or a.id < p_before)
    and (p_all or coalesce(
      case when a.table_name = 'countries' and a.row_id ~* '^[0-9a-f-]{36}$' then a.row_id::uuid end,
      case when coalesce(a.after ->> 'country_id', a.before ->> 'country_id') ~* '^[0-9a-f-]{36}$'
           then coalesce(a.after ->> 'country_id', a.before ->> 'country_id')::uuid end,
      case when a.context ->> 'countryId' ~* '^[0-9a-f-]{36}$' then (a.context ->> 'countryId')::uuid end
    ) = any (p_countries))
  order by a.id desc
  limit least(greatest(p_limit, 1), 201)
$$;

revoke all on function app.audit_read(boolean, uuid[], bigint, integer) from public;
grant execute on function app.audit_read(boolean, uuid[], bigint, integer) to app_api;
