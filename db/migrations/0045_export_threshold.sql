-- Phase 4a, Task 8: the export threshold alert (call 15) and the API's download check (call 14).
-- staff_notifications is insert-only for the owner role, so the API raises the in-app alert through this one definer function.
-- It works only for the requester (the session user), only once per 24 hours per requester, and writes ids and a count only.
-- It returns the System Admins who were notified, so the API can queue their staff emails in the same transaction.
create function app.report_export_threshold_alert(p_user uuid, p_count integer) returns setof uuid
language plpgsql security definer
set search_path = pg_catalog, pg_temp
as $$
begin
  if p_user is null or p_user is distinct from app.setting_uuid('app.user_id') or p_count < 21 then
    return;
  end if;
  if exists (
    select 1 from public.staff_notifications n
     where n.kind = 'export_threshold' and n.payload ->> 'userId' = p_user::text and n.created_at > now() - interval '24 hours'
  ) then
    return;
  end if;
  return query
    with admins as (
      select r.user_id, min(r.country_id::text)::uuid as country_id
        from public.user_country_roles r
        join public.users u on u.id = r.user_id and u.deactivated_at is null
       where r.role = 'system_admin'
       group by r.user_id
    ), ins as (
      insert into public.staff_notifications (user_id, country_id, kind, payload)
      select a.user_id, a.country_id, 'export_threshold', jsonb_build_object('userId', p_user, 'count', p_count) from admins a
      returning user_id
    )
    select ins.user_id from ins;
end $$;
revoke all on function app.report_export_threshold_alert(uuid, integer) from public;
grant execute on function app.report_export_threshold_alert(uuid, integer) to app_api;

-- The download check (call 14, "Download link"): the lifecycle guard of 0044 is granted to the worker only, so the API reaches it
-- through this wrapper, which answers only for the requester's own export (anything else is export_not_found).
create function app.report_export_guard_api(p_id uuid) returns table (ok boolean, error text, params jsonb)
language plpgsql security definer
set search_path = pg_catalog, pg_temp
as $$
begin
  if not exists (select 1 from public.report_exports x where x.id = p_id and x.requested_by = app.setting_uuid('app.user_id')) then
    return query select false, 'export_not_found'::text, '{}'::jsonb;
    return;
  end if;
  return query select g.ok, g.error, g.params from app.report_export_guard(p_id) g;
end $$;
revoke all on function app.report_export_guard_api(uuid) from public;
grant execute on function app.report_export_guard_api(uuid) to app_api;

-- The export alert email names the staff member who exported (a staff display name, never beneficiary data): one more allowed variable.
alter table outbox_messages drop constraint staff_vars_allowlist;
alter table outbox_messages add constraint staff_vars_allowlist check (
  recipient_kind <> 'staff' or (jsonb_typeof(vars) = 'object' and (vars - array['recipientName', 'link', 'count', 'actorName']) = '{}'::jsonb)
);
