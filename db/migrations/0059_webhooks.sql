-- Phase 4b, Task 8: what a Twilio callback needs. A webhook (and the reconcile job) has no staff session, and row-level security on
-- person_contacts, messaging_consents and outbox_messages is country-scoped or column-limited, so a number shared by persons of two
-- countries would be partly invisible. These definer functions (run as app_owner, hence the owner policies below) see every person on
-- the number and write each person's event with that person's own country_id.
--   * app.messaging_stop / app.messaging_start: STOP and START (design 12.6), the rules of ConsentService:
--       a repeated STOP writes nothing for tuples already withdrawn; START restores only what the latest STOP withdrew and only for a number
--       with one person; a shared number opens one open `start_shared_number` follow-up per country and restores nothing.
--   * app.apply_message_status: one status callback (or one status fetched from Twilio) for one outbox row. Monotonic, duplicates absorbed
--       by outbox_callbacks (sid, status); failed and undelivered are final unless a later delivered or read arrives.
--   * inbound_messages + app.store_inbound_message: a reply that is not STOP or START, kept for the Messages page; no auto-reply.
-- Recovery: forward fix only (add-only). Nothing here changes existing rows.

create policy owner_update on outbox_messages for update to app_owner using (true) with check (true);
create policy owner_all on outbox_callbacks for all to app_owner using (true) with check (true);
create policy owner_read on messaging_consents for select to app_owner using (true);
create policy owner_insert on messaging_consents for insert to app_owner with check (true);
create policy owner_read on consent_exceptions for select to app_owner using (true);
create policy owner_insert on consent_exceptions for insert to app_owner with check (true);

-- ---- replies that are not STOP or START
create table inbound_messages (
  id bigint generated always as identity primary key,
  sid text not null,
  -- the country of a person on the number; one row per country when the number is shared; null when nobody knows the number
  country_id uuid references countries (id),
  channel text not null check (channel in ('whatsapp', 'sms')),
  from_e164 text not null,
  body text,
  received_at timestamptz not null default now()
);
create unique index inbound_messages_sid on inbound_messages (sid, coalesce(country_id, '00000000-0000-0000-0000-000000000000'::uuid));
create index inbound_messages_country on inbound_messages (country_id, received_at desc);
alter table inbound_messages enable row level security;
alter table inbound_messages force row level security;
create policy country_scope on inbound_messages for select to app_api
  using (country_id = any (((select app.staff_country_ids())::uuid[])));
create policy owner_all on inbound_messages for all to app_owner using (true) with check (true);
revoke all on inbound_messages from public, app_hooks, app_migrator, app_public, app_worker;
grant select on inbound_messages to app_api;
select app.attach_audit('inbound_messages', '{body, from_e164}');

create function app.store_inbound_message(p_sid text, p_e164 text, p_channel text, p_body text) returns int
language plpgsql security definer
set search_path = pg_catalog
as $$
declare
  v_countries uuid[];
  v_n int;
begin
  select coalesce(array_agg(distinct pc.country_id), '{}') into v_countries
  from public.phone_numbers pn join public.person_contacts pc on pc.phone_number_id = pn.id where pn.e164 = p_e164;
  if cardinality(v_countries) = 0 then v_countries := array[null::uuid]; end if;
  insert into public.inbound_messages (sid, country_id, channel, from_e164, body)
  select p_sid, c, p_channel, p_e164, left(p_body, 1000) from unnest(v_countries) c
  on conflict do nothing;
  get diagnostics v_n = row_count;
  return v_n;
end $$;
revoke all on function app.store_inbound_message(text, text, text, text) from public;
grant execute on function app.store_inbound_message(text, text, text, text) to app_api;

-- ---- STOP
-- One row per person on the number: the withdrawal event written, or null when nothing was left to withdraw.
create function app.messaging_stop(p_e164 text, p_channel text) returns table (out_person uuid, out_event bigint)
language plpgsql security definer
set search_path = pg_catalog
as $$
declare
  v_phone uuid;
  r record;
  v_purposes text[];
  v_event bigint;
begin
  if p_channel is null or p_channel not in ('whatsapp', 'sms') then raise exception 'channel must be whatsapp or sms'; end if;
  select id into v_phone from public.phone_numbers where e164 = p_e164;
  if v_phone is null then return; end if;
  for r in
    select distinct x.person_id as pid, x.country_id as cid from (
      select pc.person_id, pc.country_id from public.person_contacts pc where pc.phone_number_id = v_phone
      union all
      select c.person_id, c.country_id from public.messaging_consents c where c.phone_number_id = v_phone and c.person_id is not null
    ) x order by 1
  loop
    -- tuples already withdrawn get no event: a repeated STOP is a no-op, so the first STOP stays the one a START reverses
    select coalesce(array_agg(u.p order by u.ord), '{}') into v_purposes
    from unnest(array['invitation', 'application_updates', 'digital_id', 'assistance_notifications', 'distribution_reminders']) with ordinality as u (p, ord)
    where coalesce((select c.status from public.messaging_consents c
                    where c.person_id = r.pid and c.phone_number_id = v_phone and p_channel = any (c.channels) and u.p = any (c.purposes)
                    order by c.recorded_at desc, c.id desc limit 1), '') <> 'withdrawn';
    v_event := null;
    if cardinality(v_purposes) > 0 then
      insert into public.messaging_consents (country_id, person_id, phone_number_id, status, purposes, channels, source)
      values (r.cid, r.pid, v_phone, 'withdrawn', v_purposes, array[p_channel], 'stop_reply')
      returning id into v_event;
    end if;
    out_person := r.pid;
    out_event := v_event;
    return next;
  end loop;
end $$;
revoke all on function app.messaging_stop(text, text) from public;
grant execute on function app.messaging_stop(text, text) to app_api;

-- ---- START
-- (restored, exception): `restored` purposes were granted again, or `exception` names the follow-up item opened for a shared number
-- (the first country's, when the number is shared across countries; every country gets its own).
create function app.messaging_start(p_e164 text, p_channel text) returns table (out_restored int, out_exception uuid)
language plpgsql security definer
set search_path = pg_catalog
as $$
declare
  v_phone uuid;
  v_pids uuid[];
  v_cids uuid[];
  v_n int;
  v_person uuid;
  v_country uuid;
  v_stop record;
  v_purposes text[];
  c record;
  v_ex uuid;
  v_first uuid;
begin
  if p_channel is null or p_channel not in ('whatsapp', 'sms') then raise exception 'channel must be whatsapp or sms'; end if;
  select id into v_phone from public.phone_numbers where e164 = p_e164;
  if v_phone is null then out_restored := 0; out_exception := null; return next; return; end if;

  select coalesce(array_agg(d.person_id order by d.person_id), '{}'), coalesce(array_agg(d.country_id order by d.person_id), '{}') into v_pids, v_cids
  from (
    select distinct x.person_id, x.country_id from (
      select pc.person_id, pc.country_id from public.person_contacts pc where pc.phone_number_id = v_phone
      union all
      select cn.person_id, cn.country_id from public.messaging_consents cn where cn.phone_number_id = v_phone and cn.person_id is not null
    ) x
  ) d;
  v_n := cardinality(v_pids);

  if v_n = 0 then out_restored := 0; out_exception := null; return next; return; end if;

  if v_n > 1 then
    for c in select t.cid, array_agg(t.pid order by t.pid) as pids from unnest(v_pids, v_cids) as t (pid, cid) group by t.cid order by t.cid loop
      v_ex := null;
      select e.id into v_ex from public.consent_exceptions e
      where e.kind = 'start_shared_number' and e.status = 'open' and e.phone_number_id = v_phone and e.country_id = c.cid and e.detail->>'channel' = p_channel
      order by e.created_at limit 1;
      if v_ex is null then
        insert into public.consent_exceptions (country_id, kind, phone_number_id, detail)
        values (c.cid, 'start_shared_number', v_phone, jsonb_build_object('channel', p_channel, 'personIds', to_jsonb(c.pids)))
        returning id into v_ex;
      end if;
      v_first := coalesce(v_first, v_ex);
    end loop;
    out_restored := 0; out_exception := v_first; return next; return;
  end if;

  v_person := v_pids[1];
  v_country := v_cids[1];
  select c2.id, c2.recorded_at into v_stop from public.messaging_consents c2
  where c2.person_id = v_person and c2.phone_number_id = v_phone and p_channel = any (c2.channels) and c2.source = 'stop_reply' and c2.status = 'withdrawn'
  order by c2.recorded_at desc, c2.id desc limit 1;
  if v_stop.id is null then out_restored := 0; out_exception := null; return next; return; end if;

  -- restorable: this STOP is the newest event for the purpose (nothing changed it since), and just before it the purpose was granted
  select coalesce(array_agg(u.p order by u.ord), '{}') into v_purposes
  from unnest(array['invitation', 'application_updates', 'digital_id', 'assistance_notifications', 'distribution_reminders']) with ordinality as u (p, ord)
  where (select c3.id from public.messaging_consents c3
         where c3.person_id = v_person and c3.phone_number_id = v_phone and p_channel = any (c3.channels) and u.p = any (c3.purposes)
         order by c3.recorded_at desc, c3.id desc limit 1) = v_stop.id
    and coalesce((select c4.status from public.messaging_consents c4
                  where c4.person_id = v_person and c4.phone_number_id = v_phone and p_channel = any (c4.channels) and u.p = any (c4.purposes)
                    and (c4.recorded_at, c4.id) < (v_stop.recorded_at, v_stop.id)
                  order by c4.recorded_at desc, c4.id desc limit 1), '') = 'granted';
  if cardinality(v_purposes) = 0 then out_restored := 0; out_exception := null; return next; return; end if;
  insert into public.messaging_consents (country_id, person_id, phone_number_id, status, purposes, channels, source, stop_event_id)
  values (v_country, v_person, v_phone, 'granted', v_purposes, array[p_channel], 'start_reply', v_stop.id);
  out_restored := cardinality(v_purposes); out_exception := null; return next;
end $$;
revoke all on function app.messaging_start(text, text) from public;
grant execute on function app.messaging_start(text, text) to app_api;

-- ---- delivery status
-- The row is named by `p_outbox` (the `?o=` of the callback URL) or, without it, by its SID. A SID is attached to a row only from its own
-- callback or when the row has none yet; a row that holds another SID, or a SID held by another row, is left alone ('sid_mismatch').
-- Returns what happened: applied | ignored_order | duplicate | ignored_status | unknown_message | not_applicable | sid_mismatch.
create function app.apply_message_status(p_outbox uuid, p_sid text, p_status text, p_error text default null) returns text
language plpgsql security definer
set search_path = pg_catalog
as $$
declare
  o record;
  v_new text;
  v_cur_rank int;
  v_new_rank int;
  v_n int;
begin
  v_new := case p_status
    when 'queued' then 'accepted' when 'scheduled' then 'accepted' when 'accepted' then 'accepted' when 'sending' then 'accepted'
    when 'sent' then 'sent' when 'delivered' then 'delivered' when 'read' then 'read'
    when 'failed' then 'failed' when 'canceled' then 'failed' when 'undelivered' then 'undelivered' else null end;
  if v_new is null or p_sid is null or p_sid = '' then return 'ignored_status'; end if;

  if p_outbox is not null then
    select m.id, m.status, m.provider_id, m.channel into o from public.outbox_messages m where m.id = p_outbox for update;
  else
    select m.id, m.status, m.provider_id, m.channel into o from public.outbox_messages m where m.provider_id = p_sid for update;
  end if;
  if o.id is null then return 'unknown_message'; end if;
  if o.channel not in ('whatsapp', 'sms') or o.status in ('queued', 'suppressed') then return 'not_applicable'; end if;
  if o.provider_id is not null and o.provider_id <> p_sid then return 'sid_mismatch'; end if;
  if o.provider_id is null then
    if exists (select 1 from public.outbox_messages x where x.provider_id = p_sid) then return 'sid_mismatch'; end if;
    update public.outbox_messages set provider_id = p_sid, sent_at = coalesce(sent_at, now()), updated_at = now() where id = o.id;
  end if;

  insert into public.outbox_callbacks (sid, status) values (p_sid, p_status) on conflict do nothing;
  get diagnostics v_n = row_count;
  if v_n = 0 then return 'duplicate'; end if;

  if v_new in ('failed', 'undelivered') then
    if o.status in ('processing', 'awaiting_investigation', 'accepted', 'sent') then
      update public.outbox_messages
      set status = v_new, updated_at = now(), last_error = case when p_error is not null and p_error <> '' then 'twilio_error_' || left(p_error, 12) else last_error end
      where id = o.id;
      return 'applied';
    end if;
    return 'ignored_order';
  end if;

  v_cur_rank := case o.status when 'processing' then 0 when 'awaiting_investigation' then 0 when 'accepted' then 1 when 'sent' then 2
    when 'delivered' then 3 when 'read' then 4 when 'failed' then 2 when 'undelivered' then 2 else 0 end;
  v_new_rank := case v_new when 'accepted' then 1 when 'sent' then 2 when 'delivered' then 3 else 4 end;
  if v_new_rank > v_cur_rank then
    update public.outbox_messages set status = v_new, updated_at = now() where id = o.id;
    return 'applied';
  end if;
  return 'ignored_order';
end $$;
revoke all on function app.apply_message_status(uuid, text, text, text) from public;
grant execute on function app.apply_message_status(uuid, text, text, text) to app_api, app_worker;

-- ---- unknown outcome, for good
-- A row that was ever `awaiting_investigation`, or was closed as never_sent / unknown_outcome / no_sid_after_10_minutes /
-- ambiguous_candidates, may have reached the family: it is never chased with an automatic fallback. The flag is set by trigger on
-- every path that gets there and never cleared (a later callback may overwrite last_error; the flag stays).
alter table outbox_messages add column outcome_unknown boolean not null default false;
create function app.outbox_outcome_unknown() returns trigger
language plpgsql
set search_path = pg_catalog
as $$
begin
  if new.status = 'awaiting_investigation'
     or new.last_error in ('never_sent', 'unknown_outcome', 'no_sid_after_10_minutes', 'ambiguous_candidates')
     or (tg_op = 'UPDATE' and old.outcome_unknown) then
    new.outcome_unknown := true;
  end if;
  return new;
end $$;
create trigger outbox_outcome_unknown before insert or update on outbox_messages
  for each row execute function app.outbox_outcome_unknown();
