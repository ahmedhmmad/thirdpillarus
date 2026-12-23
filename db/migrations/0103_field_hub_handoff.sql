-- Handing the hub to another phone. The API asks for an enrolled supervisor's PIN each time.
--
-- Can the current hub be replaced without a further reason? It released itself, its phone is out of use, or its host may no longer
-- host. The policy below, the API and the field package all ask this function, so they cannot disagree.
create function app.field_hub_replaceable(p_distribution uuid) returns boolean
language sql stable security definer
set search_path = pg_catalog, pg_temp
as $$
  select exists (
    select 1 from public.field_hubs h join public.devices d on d.id = h.device_id
    where h.distribution_id = p_distribution and h.replaced_at is null and h.country_id = any (app.staff_country_ids())
      and (h.released_at is not null or d.revoked_at is not null or d.wipe_requested_at is not null
           or not app.field_supervisor(h.distribution_id, h.user_id)))
$$;
revoke all on function app.field_hub_replaceable(uuid) from public;
grant execute on function app.field_hub_replaceable(uuid) to app_api;

-- The host releases its own hub, or an assigned supervisor marks it replaced: with a reason when it could still be in use.
-- A replaced registration is history and never changes again; who hosted, on which phone and since when never change at all.
grant update (released_at, replaced_at, replaced_reason, replaced_by_supervisor) on field_hubs to app_api;
create policy host_handoff on field_hubs for update to app_api using (
  replaced_at is null
  and country_id = any (((select app.staff_country_ids())::uuid[]))
  and app.field_supervisor(distribution_id, app.setting_uuid('app.user_id'))
) with check (
  country_id = any (((select app.staff_country_ids())::uuid[]))
  and case when replaced_at is null
    then released_at is not null and user_id = app.setting_uuid('app.user_id')
    else app.field_supervisor(distribution_id, replaced_by_supervisor)
      and (replaced_reason is not null or app.field_hub_replaceable(distribution_id))
  end
);

-- What the server needs about the author of a handover that a hub relays. Only for a phone the caller registered as a hub of the
-- distribution, now or earlier (else no row). It does not go through app.can_manage_device_user: the staff of a distribution can
-- include a System Admin or someone without a role in its country, whose phones a Country Manager may not manage.
create function app.field_relay_author(p_distribution uuid, p_hub_device uuid, p_staff uuid, p_device uuid, p_package uuid)
returns table (replaced boolean, revoked boolean, deactivated boolean, assigned boolean, pulled_at timestamptz)
language sql stable security definer
set search_path = pg_catalog, pg_temp
as $$
  select h.replaced_at is not null, d.revoked_at is not null or d.wiped_at is not null, u.deactivated_at is not null,
         exists (select 1 from public.distribution_staff s where s.distribution_id = h.distribution_id and s.user_id = p_staff),
         (select coalesce(p.last_pulled_at, p.generated_at) from public.field_packages p
           where p.id = p_package and p.distribution_id = h.distribution_id and p.user_id = p_staff and p.device_id = p_device)
  from public.field_hubs h
  join public.devices d on d.id = p_device and d.user_id = p_staff
  join public.users u on u.id = d.user_id
  where h.distribution_id = p_distribution and h.device_id = p_hub_device and h.user_id = app.setting_uuid('app.user_id')
    and h.country_id = any (app.staff_country_ids())
  order by h.replaced_at is null desc, h.registered_at desc
  limit 1
$$;
revoke all on function app.field_relay_author(uuid, uuid, uuid, uuid, uuid) from public;
grant execute on function app.field_relay_author(uuid, uuid, uuid, uuid, uuid) to app_api;
