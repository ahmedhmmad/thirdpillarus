-- Deleting a family's personal data, part 3: what the nightly job needs (plan of 2026-12-25, A.4 and A.6).
-- Recovery: forward fix only.

-- Files and Twilio records of an old reply from a number nobody knows belong to no family's deletion.
alter table erasure_items alter column erasure_id drop not null, alter column country_id drop not null,
  add check (erasure_id is null or country_id is not null);
alter table erasure_items drop constraint erasure_items_erasure_id_kind_ref_key;
alter table erasure_items add unique nulls not distinct (erasure_id, kind, ref);

create index households_denied on households (country_id) where status = 'denied' and erased_at is null;

-- A country setting with its default, when it is missing or not a whole number in its range.
create function app.retention_setting(p_settings jsonb, p_key text, p_default integer, p_min integer, p_max integer) returns integer
language sql immutable set search_path = pg_catalog as $$
  select case when p_settings ->> p_key ~ '^[0-9]{1,4}$' and (p_settings ->> p_key)::int between p_min and p_max then (p_settings ->> p_key)::int else p_default end
$$;

-- What is deleted by age. At most p_limit of each kind in one call; the job calls again until everything is 0.
-- Old rejected applications only get their `erasures` row here: app.erase_family does the rest, in the same night.
create function app.retention_purge(p_limit integer) returns jsonb
language plpgsql security definer
set search_path = pg_catalog, pg_temp as $$
declare
  c_phone constant uuid := '00000000-0000-0000-0000-0000000de1e7';
  c_email constant text := 'removed@invalid';
  c_keep constant interval := interval '90 days';
  ids uuid[];
  phones uuid[];
  inbound bigint[];
  n_rejected bigint; n_drafts bigint; n_rows bigint;
begin
  insert into public.erasures (country_id, household_id, reason, run_after)
  select h.country_id, h.id, 'rejected', now()
    from public.households h join public.countries c on c.id = h.country_id
   where h.status = 'denied' and h.erased_at is null
     and coalesce((select max(r.decided_at) from public.review_items r where r.household_id = h.id and r.kind = 'application'), h.created_at)
         < now() - make_interval(months => app.retention_setting(c.settings, 'purgeDeniedMonths', 12, 1, 120))
     and not exists (select 1 from public.review_items r where r.household_id = h.id and r.kind = 'application' and r.status = 'open')
     and not exists (select 1 from public.erasures e where e.household_id = h.id and e.status <> 'cancelled')
     and not exists (select 1 from app.erasure_blockers_internal(h.id))
   order by h.id limit p_limit
  on conflict do nothing;
  get diagnostics n_rejected = row_count;

  perform set_config('app.erasing', 'on', true);

  delete from public.intake_submissions s where s.id in (
    select x.id from public.intake_submissions x join public.countries c on c.id = x.country_id
     where x.status = 'draft' and x.updated_at < now() - make_interval(days => app.retention_setting(c.settings, 'purgeDraftDays', 90, 7, 365))
     order by x.id limit p_limit);
  get diagnostics n_drafts = row_count;

  delete from public.import_rows r where r.id in (
    select x.id from public.import_rows x join public.import_batches b on b.id = x.batch_id where b.updated_at < now() - c_keep order by x.id limit p_limit);
  get diagnostics n_rows = row_count;

  -- Invitations that led to no application. A cancelled one counts from its expiry date too: when it was cancelled is only in the log.
  select coalesce(array_agg(x.id), '{}') into ids from (
    select i.id from public.invitations i
     where i.household_ids = '{}' and i.status in ('failed', 'expired', 'cancelled') and i.expires_at < now() - c_keep and i.name <> '-'
       and not exists (select 1 from public.outbox_messages o where o.invitation_id = i.id and o.status in ('queued', 'processing', 'awaiting_investigation'))
     order by i.id limit p_limit) x;
  select coalesce(array_agg(distinct i.phone_number_id), '{}') into phones from public.invitations i where i.id = any (ids) and i.phone_number_id is not null;
  insert into public.erasure_items (country_id, kind, ref)
  select distinct on (o.provider_id) o.country_id, 'twilio', o.provider_id from public.outbox_messages o
   where o.invitation_id = any (ids) and o.channel in ('whatsapp', 'sms') and o.provider_id is not null
  on conflict do nothing;
  update public.outbox_messages o set phone_number_id = case when o.phone_number_id is null then null else c_phone end, email = case when o.email is null then null else c_email end,
         vars = '{}', body = case when o.body is null then null else '-' end, last_error = null
   where o.invitation_id = any (ids);
  update public.messaging_consents m set phone_number_id = case when m.phone_number_id is null then null else c_phone end,
         email = case when m.email is null then null else c_email end, evidence = null
   where m.invitation_id = any (ids);
  update public.invitations i set name = '-', phone_number_id = case when i.phone_number_id is null then null else c_phone end,
         email = case when i.email is null then null else c_email end, token_ciphertext = null, cancel_reason = case when i.cancel_reason is null then null else '-' end
   where i.id = any (ids);
  delete from public.phone_numbers p where p.id = any (phones) and p.id <> c_phone
     and not exists (select 1 from public.person_contacts x where x.phone_number_id = p.id)
     and not exists (select 1 from public.outbox_messages x where x.phone_number_id = p.id)
     and not exists (select 1 from public.invitations x where x.phone_number_id = p.id)
     and not exists (select 1 from public.messaging_consents x where x.phone_number_id = p.id)
     and not exists (select 1 from public.consent_exceptions x where x.phone_number_id = p.id);

  -- Replies from numbers nobody knows
  select coalesce(array_agg(x.id), '{}') into inbound from (
    select i.id from public.inbound_messages i where i.household_id is null and i.received_at < now() - c_keep order by i.id limit p_limit) x;
  insert into public.erasure_items (country_id, kind, ref)
  select distinct on (x.kind, x.ref) x.country_id, x.kind, x.ref from (
    select i.country_id, 'twilio' as kind, i.sid as ref from public.inbound_messages i where i.id = any (inbound)
    union all select m.country_id, 'file', m.s3_key from public.inbound_media m where m.inbound_id = any (inbound) and m.s3_key is not null) x
  on conflict do nothing;
  delete from public.inbound_media m where m.inbound_id = any (inbound);
  delete from public.inbound_messages i where i.id = any (inbound);

  perform set_config('app.erasing', 'off', true);
  return jsonb_build_object('rejected', n_rejected, 'drafts', n_drafts, 'importRows', n_rows, 'invitations', cardinality(ids), 'replies', cardinality(inbound));
end $$;

-- The deletions that are due.
create function app.erasures_due(p_limit integer) returns setof uuid
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select e.id from public.erasures e where e.status = 'waiting' and e.run_after <= now() order by e.run_after, e.id limit p_limit
$$;

-- What is still to delete outside, after p_after. `in_use`: another country's or family's reply came with the same Twilio record, so it stays;
-- whoever goes last takes it along.
create function app.erasure_items_open(p_after bigint, p_limit integer) returns table (id bigint, kind text, ref text, in_use boolean)
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select i.id, i.kind, i.ref, i.kind = 'twilio' and exists (select 1 from public.inbound_messages m where m.sid = i.ref)
    from public.erasure_items i where i.done_at is null and i.id > p_after order by i.id limit p_limit
$$;

-- Nothing left outside: the deletion is done.
create function app.finish_erasures() returns integer
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare n integer;
begin
  update public.erasures e set status = 'done', done_at = now()
   where e.status = 'finishing' and not exists (select 1 from public.erasure_items i where i.erasure_id = e.id and i.done_at is null);
  get diagnostics n = row_count;
  return n;
end $$;

revoke all on function app.retention_setting(jsonb, text, integer, integer, integer), app.retention_purge(integer), app.erasures_due(integer),
  app.erasure_items_open(bigint, integer), app.finish_erasures() from public;
grant execute on function app.retention_purge(integer), app.erasures_due(integer), app.erasure_items_open(bigint, integer), app.finish_erasures() to app_worker;
