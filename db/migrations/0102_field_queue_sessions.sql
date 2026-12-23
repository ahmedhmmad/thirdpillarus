-- NULL identifies an ordinary session. A restricted session never has an
-- empty scope. Only opaque pending item identifiers are retained here.
-- Each opening is written to the audit log (field_queue_opened).
alter table sessions add column queue_items uuid[] check (
  queue_items is null or (device_id is not null and cardinality(queue_items) between 1 and 1000)
);

-- What a phone recorded can still be handed in after its country was locked down, or its owner's roles changed: the server gave this
-- person the list on this phone, or already took the handover from it. These name the country of that one distribution or handover, for
-- the caller's own phone only (else null). The API still checks the permission and sends the handover to review.
create function app.field_download_country(p_distribution uuid, p_device uuid) returns uuid
language sql stable security definer
set search_path = pg_catalog, pg_temp
as $$
  select p.country_id from public.field_packages p
  where p.distribution_id = p_distribution and p.device_id = p_device and p.user_id = app.setting_uuid('app.user_id')
  limit 1
$$;
create function app.field_handover_country(p_collection uuid, p_device uuid) returns uuid
language sql stable security definer
set search_path = pg_catalog, pg_temp
as $$
  select c.country_id from public.collection_events c
  where c.id = p_collection
    and ((c.staff_user_id = app.setting_uuid('app.user_id') and c.device_id = p_device)
      or exists (select 1 from public.sync_batches b where b.id = c.batch_id and b.user_id = app.setting_uuid('app.user_id') and b.device_id = p_device))
$$;
revoke all on function app.field_download_country(uuid, uuid), app.field_handover_country(uuid, uuid) from public;
grant execute on function app.field_download_country(uuid, uuid), app.field_handover_country(uuid, uuid) to app_api;
