-- Misuse alerts (tasks B2 and B3): a worker job counts, every 15 minutes and never inside a request, how many families each person
-- opened, how much they exported, how many ID numbers they showed and what they did outside working hours, per country, and tells every
-- other active System Admin when a limit of that country is passed. An alert is a request to look; it blocks nothing.
-- The limits are country settings; the defaults here and in MisuseSettingsSchema (packages/shared) are the same (db/misuse-alerts.test.ts).
-- app.report_export_threshold_alert (0045) goes: this job counts the exports now. Its notices keep their kind.
-- Recovery: forward fix only. To undo: restore app.audit_read of 0021 and the function of 0045, and drop what is created here.

create table misuse_alerts (
  id uuid primary key default gen_random_uuid(),
  country_id uuid not null references countries (id),
  user_id uuid not null references users (id),
  signal text not null check (signal in ('opens', 'exports', 'export_rows', 'ids', 'off_hours')),
  count integer not null check (count > 0),
  limit_value integer not null check (limit_value > 0),
  window_from timestamptz not null,
  window_to timestamptz not null,
  created_at timestamptz not null default now(),
  reviewed_at timestamptz,
  reviewed_by uuid references users (id),
  note text check (char_length(note) <= 1000),
  unique (country_id, user_id, signal, window_from),
  constraint misuse_alerts_window check (window_to > window_from),
  constraint misuse_alerts_review check ((reviewed_at is null) = (reviewed_by is null) and (note is null or reviewed_at is not null)),
  constraint misuse_alerts_not_own check (reviewed_by is distinct from user_id)
);
create index misuse_alerts_list on misuse_alerts (created_at desc, id desc);

-- Does the session's user manage users? `users` is organisation-wide, and only a System Admin can hold it.
create function app.session_manages_users() returns boolean
language sql stable security definer
set search_path = pg_catalog, pg_temp
as $$
  select exists (select 1 from public.countries c where app.staff_has_permission(app.setting_uuid('app.user_id'), c.id, 'users'))
$$;
revoke all on function app.session_manages_users() from public;
grant execute on function app.session_manages_users() to app_api;

alter table misuse_alerts enable row level security;
alter table misuse_alerts force row level security;
create policy owner_all on misuse_alerts for all to app_owner using (true) with check (true);
create policy admin_read on misuse_alerts for select to app_api
  using (country_id = any (((select app.staff_country_ids())::uuid[])) and (select app.session_manages_users()));
-- Reviewed once, and never by the person the alert is about.
create policy admin_review on misuse_alerts for update to app_api
  using (country_id = any (((select app.staff_country_ids())::uuid[])) and (select app.session_manages_users())
         and reviewed_at is null and user_id is distinct from (select app.setting_uuid('app.user_id')))
  with check (reviewed_by = (select app.setting_uuid('app.user_id')));
revoke all on misuse_alerts from public, app_api, app_worker, app_hooks, app_migrator, app_public;
grant select on misuse_alerts to app_api;
grant update (reviewed_at, reviewed_by, note) on misuse_alerts to app_api;
-- the note is free text: the log says that it was written, not what it says
select app.attach_audit('misuse_alerts', array['note']);

alter table staff_notifications drop constraint staff_notifications_kind_check;
alter table staff_notifications add constraint staff_notifications_kind_check
  check (kind in ('zakat_changes', 'override_added', 'export_threshold', 'schedule_created', 'schedule_blocked', 'staff_account_created', 'misuse_alert'));

-- Same function as 0021 plus one rule: an alert and the notices about it are seen only by a reader of the whole log. A Country Manager
-- reads the log of their country, and the alert may be about them.
create or replace function app.audit_read(p_all boolean, p_countries uuid[], p_before bigint, p_limit integer)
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
  cross join lateral (select coalesce(
      case when a.table_name = 'countries' and a.row_id ~* '^[0-9a-f-]{36}$' then a.row_id::uuid end,
      case when coalesce(a.after ->> 'country_id', a.before ->> 'country_id') ~* '^[0-9a-f-]{36}$'
           then coalesce(a.after ->> 'country_id', a.before ->> 'country_id')::uuid end,
      case when a.context ->> 'countryId' ~* '^[0-9a-f-]{36}$' then (a.context ->> 'countryId')::uuid end
    ) as cid) c
  where (p_before is null or a.id < p_before)
    and (p_all or c.cid = any (p_countries))
    and (p_all or not (coalesce(a.table_name = 'misuse_alerts', false)
                       or (coalesce(a.table_name = 'staff_notifications', false)
                           and coalesce(coalesce(a.after ->> 'kind', a.before ->> 'kind') = 'misuse_alert', false))))
    and (not (coalesce(a.table_name = 'medical_needs', false)
              or (coalesce(a.table_name = 'documents', false) and coalesce(coalesce(a.after ->> 'area', a.before ->> 'area') = 'medical', false))
              or coalesce(a.context ->> 'area' = 'medical', false))
         or app.can_medical(c.cid))
  order by a.id desc
  limit least(greatest(p_limit, 1), 201)
$$;

-- ---- the limits: a country's settings, or the default for each one that is missing or unusable
create function app.misuse_settings(p_settings jsonb)
returns table (opens integer, exports integer, export_rows integer, ids integer, off_hours integer, work_start time, work_end time)
language sql immutable
set search_path = pg_catalog
as $$
  select n.opens, n.exports, n.export_rows, n.ids, n.off_hours,
         case when h.s <> h.e then h.s else time '06:00' end, case when h.s <> h.e then h.e else time '22:00' end
  from (select
      case when p_settings ->> 'alertOpensPerHour' ~ '^[1-9][0-9]{0,5}$' then (p_settings ->> 'alertOpensPerHour')::integer else 60 end as opens,
      case when p_settings ->> 'alertExportsPerDay' ~ '^[1-9][0-9]{0,5}$' then (p_settings ->> 'alertExportsPerDay')::integer else 20 end as exports,
      case when p_settings ->> 'alertExportRowsPerDay' ~ '^[1-9][0-9]{0,5}$' then (p_settings ->> 'alertExportRowsPerDay')::integer else 500 end as export_rows,
      case when p_settings ->> 'alertIdsPerDay' ~ '^[1-9][0-9]{0,5}$' then (p_settings ->> 'alertIdsPerDay')::integer else 10 end as ids,
      case when p_settings ->> 'alertOffHours' ~ '^[1-9][0-9]{0,5}$' then (p_settings ->> 'alertOffHours')::integer else 5 end as off_hours
    ) n,
    (select
      case when p_settings ->> 'workStart' ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' then (p_settings ->> 'workStart')::time else time '06:00' end as s,
      case when p_settings ->> 'workEnd' ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' then (p_settings ->> 'workEnd')::time else time '22:00' end as e
    ) h
$$;
revoke all on function app.misuse_settings(jsonb) from public;

-- The exports and shown ID numbers in the audit log, one row per country: a file covering two countries counts in both, with all its
-- rows, because the entry does not split them. `what` is the person whose ID number was shown.
create function app.misuse_log_events(p_from timestamptz, p_to timestamptz)
returns table (kind text, user_id uuid, country_id uuid, at timestamptz, what text, file_rows integer)
language sql stable security definer
set search_path = pg_catalog, pg_temp
as $$
  select case a.action when 'id_decrypt' then 'id' when 'export_requested' then 'pdf_' || coalesce(a.context ->> 'kind', 'dashboard')
                       when 'households_exported' then 'csv_families' when 'program_members_exported' then 'csv_members' else 'csv_statement' end,
         a.user_id, c.id, a.at, lower(a.context ->> 'personId'),
         case when a.action in ('households_exported', 'program_members_exported') and jsonb_typeof(a.context -> 'rows') = 'number'
              then (a.context ->> 'rows')::integer end
    from public.audit_log a
    join public.countries c on lower(a.context ->> 'countryId') = c.id::text or a.context -> 'countryIds' ? c.id::text
   where a.at >= p_from and a.at <= p_to and a.kind = 'business' and a.user_id is not null
     and a.action in ('id_decrypt', 'export_requested', 'households_exported', 'program_members_exported', 'statement_exported')
$$;
revoke all on function app.misuse_log_events(timestamptz, timestamptz) from public;

-- Makes the alerts due at p_now and the notices for them, and returns whom to email. Looks back a day, so an hour or a night that ended
-- while the job was stopped is still checked. One alert per person, country and signal in 24 hours (for unusual hours: per night).
create function app.misuse_check(p_now timestamptz) returns table (alert_id uuid, recipient uuid)
language plpgsql volatile security definer
set search_path = pg_catalog, pg_temp
as $$
begin
  perform pg_advisory_xact_lock(7310002); -- two runs at once would both alert
  return query
  with c as materialized (
    select co.id, co.time_zone as tz, s.* from public.countries co cross join lateral app.misuse_settings(co.settings) s
  ), ev as materialized (
    -- a night that ended a day ago began at most two days ago
    select 'open' as kind, o.user_id, o.country_id, o.opened_at as at, o.household_id::text as what, null::integer as file_rows, o.hour
      from public.record_opens o where o.hour > p_now - interval '50 hours' and o.opened_at <= p_now
    union all
    select l.kind, l.user_id, l.country_id, l.at, l.what, l.file_rows, null from app.misuse_log_events(p_now - interval '50 hours', p_now) l
  ), nights as (
    select c.id as country_id, c.off_hours, (d.day + c.work_end) at time zone c.tz as n_from,
           (d.day + case when c.work_start > c.work_end then 0 else 1 end + c.work_start) at time zone c.tz as n_to
      from c cross join lateral (select (p_now at time zone c.tz)::date - g.i as day from generate_series(0, 2) g (i)) d
  ), hits as (
    -- gap: how far from this window another alert still counts as the same 24 hours
    select e.country_id, e.user_id, 'opens' as signal, count(*) as n, c.opens as lim, e.hour as w_from, e.hour + interval '1 hour' as w_to, interval '23 hours' as gap
      from ev e join c on c.id = e.country_id
     where e.kind = 'open' and e.hour >= date_trunc('hour', p_now, 'UTC') - interval '24 hours'
     group by e.country_id, e.user_id, c.opens, e.hour having count(*) > c.opens
    union all
    select e.country_id, e.user_id, s.signal, s.n, s.lim, p_now - interval '24 hours', p_now, interval '0'
      from (select x.country_id, x.user_id, count(*) filter (where x.kind <> 'id') as files, coalesce(sum(x.file_rows), 0) as file_rows,
                   count(distinct x.what) filter (where x.kind = 'id') as ids
              from ev x where x.kind <> 'open' and x.at > p_now - interval '24 hours' group by x.country_id, x.user_id) e
      join c on c.id = e.country_id
      cross join lateral (values ('exports', e.files, c.exports), ('export_rows', e.file_rows, c.export_rows), ('ids', e.ids, c.ids)) s (signal, n, lim)
     where s.n > s.lim
    union all
    -- System Admins work from other time zones: this signal leaves them out
    select e.country_id, e.user_id, 'off_hours', count(distinct (e.kind, e.what)) filter (where e.kind in ('open', 'id')) + count(*) filter (where e.kind not in ('open', 'id')),
           n.off_hours, n.n_from, n.n_to, interval '0'
      from ev e join nights n on n.country_id = e.country_id and e.at >= n.n_from and e.at < n.n_to
     where n.n_to > p_now - interval '24 hours'
       and not exists (select 1 from public.user_country_roles r where r.user_id = e.user_id and r.role = 'system_admin')
     group by e.country_id, e.user_id, n.off_hours, n.n_from, n.n_to
    having count(distinct (e.kind, e.what)) filter (where e.kind in ('open', 'id')) + count(*) filter (where e.kind not in ('open', 'id')) >= n.off_hours
  ), fresh as (
    select distinct on (h.country_id, h.user_id, h.signal) h.* from hits h
     where not exists (select 1 from public.misuse_alerts m
                        where m.country_id = h.country_id and m.user_id = h.user_id and m.signal = h.signal
                          and m.window_from < h.w_to + h.gap and m.window_to > h.w_from - h.gap)
     order by h.country_id, h.user_id, h.signal, h.w_from
  ), made as (
    insert into public.misuse_alerts as m (country_id, user_id, signal, count, limit_value, window_from, window_to, created_at)
    select f.country_id, f.user_id, f.signal, least(f.n, 2147483647)::integer, f.lim, f.w_from, f.w_to, p_now from fresh f
    returning m.id, m.country_id, m.user_id, m.signal, m.count
  ), told as (
    insert into public.staff_notifications as n (user_id, country_id, kind, payload)
    select a.user_id, made.country_id, 'misuse_alert',
           jsonb_build_object('userId', made.user_id, 'signal', made.signal, 'count', made.count, 'alertId', made.id)
      from made
      join (select distinct r.user_id from public.user_country_roles r
              join public.users u on u.id = r.user_id and u.deactivated_at is null where r.role = 'system_admin') a on a.user_id <> made.user_id
    returning (n.payload ->> 'alertId')::uuid as alert_id, n.user_id
  )
  select told.alert_id, told.user_id from told;
end $$;
revoke all on function app.misuse_check(timestamptz) from public;
grant execute on function app.misuse_check(timestamptz) to app_worker;

-- The email of one notice: it names the staff member in the recipient's language, and never a family. Null when it was queued before.
create function app.queue_misuse_email(p_alert uuid, p_recipient uuid, p_link text) returns uuid
language sql volatile security definer
set search_path = pg_catalog, pg_temp
as $$
  insert into public.outbox_messages (idempotency_key, channel, recipient_kind, recipient_user_id, template, vars)
  select 'misuse_alert:' || m.id || ':' || r.id, 'email', 'staff', r.id, 'misuse_alert',
         jsonb_build_object('link', p_link, 'actorName', case when r.locale = 'ar' and u.name_ar is not null then u.name_ar else u.name_en end)
    from public.misuse_alerts m
    join public.users u on u.id = m.user_id
    join public.users r on r.id = p_recipient and r.id <> m.user_id
   where m.id = p_alert
  on conflict (idempotency_key) do nothing
  returning id
$$;
revoke all on function app.queue_misuse_email(uuid, uuid, text) from public;
grant execute on function app.queue_misuse_email(uuid, uuid, text) to app_worker;

-- Openings are kept 90 days.
create function app.record_opens_purge(p_now timestamptz) returns integer
language sql volatile security definer
set search_path = pg_catalog, pg_temp
as $$
  with gone as (delete from public.record_opens where hour < p_now - interval '90 days' returning 1) select count(*)::integer from gone
$$;
revoke all on function app.record_opens_purge(timestamptz) from public;
grant execute on function app.record_opens_purge(timestamptz) to app_worker;

-- What is behind one alert, newest first: each opening, file or shown ID number, with the family's reference code. Only for whoever may
-- read the alert. At most 501 rows: the API shows 500 and says that there are more.
create function app.misuse_alert_events(p_alert uuid)
returns table (at timestamptz, kind text, ref_code text, file_rows integer)
language sql stable security definer
set search_path = pg_catalog, pg_temp
as $$
  with m as materialized (
    select x.* from public.misuse_alerts x
     where x.id = p_alert and x.country_id = any (((select app.staff_country_ids())::uuid[])) and (select app.session_manages_users())
  )
  select e.* from (
    select o.opened_at as at, 'open' as kind, h.ref_code, null::integer as file_rows
      from m join public.record_opens o on o.user_id = m.user_id and o.country_id = m.country_id and o.opened_at >= m.window_from and o.opened_at < m.window_to
      join public.households h on h.id = o.household_id
     where m.signal in ('opens', 'off_hours')
    union all
    select l.at, l.kind, h.ref_code, l.file_rows
      from m cross join lateral app.misuse_log_events(m.window_from, m.window_to) l
      left join public.persons p on p.id = case when l.kind = 'id' and l.what ~* '^[0-9a-f-]{36}$' then l.what::uuid end
      left join public.households h on h.id = p.household_id
     where l.user_id = m.user_id and l.country_id = m.country_id
       and case m.signal when 'ids' then l.kind = 'id' and l.at > m.window_from
                         when 'exports' then l.kind <> 'id' and l.at > m.window_from
                         when 'export_rows' then l.file_rows is not null and l.at > m.window_from
                         when 'off_hours' then l.at < m.window_to
                         else false end
  ) e
  order by e.at desc, e.kind, e.ref_code
  limit 501
$$;
revoke all on function app.misuse_alert_events(uuid) from public;
grant execute on function app.misuse_alert_events(uuid) to app_api;

drop function app.report_export_threshold_alert(uuid, integer);
