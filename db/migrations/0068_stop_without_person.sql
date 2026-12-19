-- 0068_stop_without_person.sql
-- Phase 4b final review C1: a STOP now reaches a number that has no person yet (an invitation number, design 12.7).
--   * app.messaging_stop: when nobody is on the number, writes ONE number-level withdrawal (person_id null, source stop_reply) in the country of
--     the number's latest invitation. app.messaging_number_stopped (0066) already reads it, so the send job, the invitation screens and the
--     consent copy all see the STOP. A repeated STOP writes nothing.
--   * app.messaging_start: lifts a number-level STOP with a number-level start_reply (stop_event_id names the STOP), also when a person
--     has since appeared on the number. A number shared by two people or more still goes to staff (start_shared_number), unchanged.
-- Both are redefined with create or replace (0059 stays as committed). Events stay append-only. Recovery: forward fix only.

create or replace function app.messaging_stop(p_e164 text, p_channel text) returns table (out_person uuid, out_event bigint)
language plpgsql security definer
set search_path = pg_catalog
as $$
declare
  v_phone uuid;
  r record;
  v_purposes text[];
  v_event bigint;
  v_any boolean := false;
  v_country uuid;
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
    v_any := true;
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

  if not v_any then
    -- nobody on the number: an invitation number. The STOP is recorded on the number itself, once.
    if not app.messaging_number_stopped(v_phone, p_channel) then
      select i.country_id into v_country from public.invitations i where i.phone_number_id = v_phone order by i.created_at desc limit 1;
      if v_country is not null then
        insert into public.messaging_consents (country_id, person_id, phone_number_id, status, purposes, channels, source)
        values (v_country, null, v_phone, 'withdrawn',
                array['invitation', 'application_updates', 'digital_id', 'assistance_notifications', 'distribution_reminders'], array[p_channel], 'stop_reply');
      end if;
    end if;
  end if;
end $$;
revoke all on function app.messaging_stop(text, text) from public;
grant execute on function app.messaging_stop(text, text) to app_api;

create or replace function app.messaging_start(p_e164 text, p_channel text) returns table (out_restored int, out_exception uuid)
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
  v_last record;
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

  -- a STOP recorded on the number itself (no person then) is lifted by the START, unless two people or more share the number
  if v_n <= 1 then
    select m.id, m.country_id, m.source, m.person_id into v_last from public.messaging_consents m
    where m.phone_number_id = v_phone and p_channel = any (m.channels) and m.source in ('stop_reply', 'start_reply')
    order by m.recorded_at desc, m.id desc limit 1;
    if v_last.id is not null and v_last.source = 'stop_reply' and v_last.person_id is null then
      insert into public.messaging_consents (country_id, person_id, phone_number_id, status, purposes, channels, source, stop_event_id)
      values (v_last.country_id, null, v_phone, 'granted',
              array['invitation', 'application_updates', 'digital_id', 'assistance_notifications', 'distribution_reminders'], array[p_channel], 'start_reply', v_last.id);
    end if;
  end if;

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
