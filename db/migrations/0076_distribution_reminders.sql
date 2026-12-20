-- Phase 4c, Task 5: distribution reminders. A reminder row carries six internal fields in `vars` (its distribution, recipient,
-- schedule version, local date, and the distribution date and place it announces), so the worker can check at send time that it is still needed without parsing the key. They are
-- allowed on distribution_reminder rows only and are never sent to Twilio (the worker renders the allowlist alone).
-- app.reminder_state gives the worker what it checks and renders, for ONE row. Recovery: forward fix only (add-only; the check is a superset).

alter table outbox_messages drop constraint household_vars_allowlist;
alter table outbox_messages add constraint household_vars_allowlist check (
  recipient_kind <> 'household'
  or (jsonb_typeof(vars) = 'object'
      and (vars - array['firstName', 'refCode', 'linkRef', 'orgShortName']
                - (case when purpose = 'distribution_reminder' then array['distributionId', 'recipientId', 'scheduleVersion', 'reminderDate', 'distributionDate', 'locationId'] else array[]::text[] end)) = '{}'::jsonb
      and (not (vars ? 'linkRef') or vars ->> 'linkRef' ~ '^(digital|invitation):[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'))
);

-- needed: the distribution is still scheduled, the recipient still waiting, the row's version the current one, and a late-collection
-- repeat still within late collection. expired: 21:00 local on the reminder's date has passed at p_now (the worker's clock). before_day: the reminder's date is
-- before the distribution day (only then does a problem open the household's message problem). The date and place are rendered.
create function app.reminder_state(p_outbox uuid, p_now timestamptz) returns table (needed boolean, expired boolean, before_day boolean, distribution_date date, place text)
language sql stable security definer
set search_path = pg_catalog
as $$
  select coalesce(d.status = 'scheduled' and r.status = 'waiting' and d.schedule_version::text = o.vars ->> 'scheduleVersion'
                  and (o.vars ->> 'reminderDate')::date <= coalesce(d.late_until, d.date), false),
         p_now >= (((o.vars ->> 'reminderDate')::date + time '21:00') at time zone c.time_zone),
         (o.vars ->> 'reminderDate')::date < d.date,
         d.date, l.name
  from public.outbox_messages o
  join public.countries c on c.id = o.country_id
  left join public.distributions d on d.id = (o.vars ->> 'distributionId')::uuid
  left join public.distribution_recipients r on r.id = (o.vars ->> 'recipientId')::uuid and r.distribution_id = d.id
  left join public.locations l on l.id = d.location_id
  where o.id = p_outbox and o.purpose = 'distribution_reminder' and o.vars ? 'reminderDate'
$$;
revoke all on function app.reminder_state(uuid, timestamptz) from public;
grant execute on function app.reminder_state(uuid, timestamptz) to app_worker;
