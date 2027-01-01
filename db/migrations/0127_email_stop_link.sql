-- The unsubscribe link of every family email (owner, 2027-01-02): one press stops email to that address at once, without staff.
--   * outbox_messages.unsubscribe_hash: the SHA-256 of the code in that email's link. The worker makes the code when it sends; it is never kept.
--   * email_stops: an address that was stopped, as its SHA-256 only. It outlives the message and the person, so that an address stopped from an
--     invitation (nobody is registered yet), or given again later, stays stopped until somebody on it agrees to email again.
--   * app.public_email_stop: looks the code up and, when asked, stops the address: the same as STOP on a phone number (0068). Everyone who has
--     the address gets a withdrawal of their own, in their own country, so the family's page shows it.
--   * app.email_stopped: what the queue and the send job ask.
-- Recovery: forward fix only. Consent events are append-only. To undo, drop both functions, the table, the index and the column.

alter table outbox_messages add column unsubscribe_hash bytea check (octet_length(unsubscribe_hash) = 32);
create unique index outbox_messages_unsubscribe on outbox_messages (unsubscribe_hash) where unsubscribe_hash is not null;
grant update (unsubscribe_hash) on outbox_messages to app_worker;

create table email_stops (
  email_hash bytea primary key check (octet_length(email_hash) = 32),
  stopped_at timestamptz not null default now()
);
alter table email_stops enable row level security;
alter table email_stops force row level security;
create policy owner_all on email_stops for all to app_owner using (true) with check (true);
revoke all on email_stops from app_api, app_worker, app_hooks, app_migrator, app_public;

create index persons_given_email on persons (lower(btrim(details ->> 'email'))) where details ->> 'email' is not null;

-- p_person: a later agreement of this person lifts the stop for them; null (an invitation): an agreement of anybody on the address does.
create function app.email_stopped(p_email text, p_person uuid) returns boolean
language sql stable security definer
set search_path = pg_catalog
as $$
  select exists (
    select 1 from public.email_stops s
    where s.email_hash = sha256(convert_to(lower(btrim(p_email)), 'UTF8'))
      and not exists (select 1 from public.messaging_consents c
                      where c.email operator(public.=) btrim(p_email)::public.citext and c.status = 'granted' and c.recorded_at > s.stopped_at
                        and (p_person is null or c.person_id = p_person)))
$$;
revoke all on function app.email_stopped(text, uuid) from public;
grant execute on function app.email_stopped(text, uuid) to app_api, app_worker;

create function app.public_email_stop(p_hash bytea, p_stop boolean) returns jsonb
language plpgsql volatile security definer
set search_path = pg_catalog
as $$
declare
  m record;
  r record;
  v_email text;
  v_purposes text[];
begin
  select o.email::text as email, o.language, o.person_id into m from public.outbox_messages o where o.unsubscribe_hash = p_hash;
  if not found then return jsonb_build_object('state', 'unknown'); end if;
  -- the family's data was deleted (0118): there is no address left to write to
  if m.email is null or m.email = 'removed@invalid' then return jsonb_build_object('state', 'ok', 'language', m.language, 'stopped', true); end if;
  v_email := lower(btrim(m.email));

  if p_stop then
    insert into public.email_stops (email_hash) values (sha256(convert_to(v_email, 'UTF8')))
    on conflict (email_hash) do update set stopped_at = excluded.stopped_at;
    for r in
      select p.id, p.country_id from public.persons p where p.id = m.person_id
      union
      select p.id, p.country_id from public.persons p where p.details ->> 'email' is not null and lower(btrim(p.details ->> 'email')) = v_email
      union
      select c.person_id, c.country_id from public.messaging_consents c where c.email operator(public.=) v_email::public.citext and c.person_id is not null
      order by 1
    loop
      -- what is withdrawn already gets no second event: pressing twice changes nothing
      select coalesce(array_agg(u.p order by u.ord), '{}') into v_purposes
      from unnest(array['invitation', 'application_updates', 'digital_id', 'assistance_notifications', 'distribution_reminders']) with ordinality as u (p, ord)
      where coalesce((select c.status from public.messaging_consents c
                      where c.person_id = r.id and c.email operator(public.=) v_email::public.citext and u.p = any (c.purposes)
                      order by c.recorded_at desc, c.id desc limit 1), '') <> 'withdrawn';
      if cardinality(v_purposes) > 0 then
        insert into public.messaging_consents (country_id, person_id, email, status, purposes, channels, source)
        values (r.country_id, r.id, v_email::public.citext, 'withdrawn', v_purposes, array['email'], 'unsubscribe_link');
      end if;
    end loop;
  end if;
  return jsonb_build_object('state', 'ok', 'language', m.language, 'stopped', app.email_stopped(v_email, m.person_id));
end $$;
revoke all on function app.public_email_stop(bytea, boolean) from public;
grant execute on function app.public_email_stop(bytea, boolean) to app_public;
