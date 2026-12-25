-- Deleting a family's personal data, part 1: the request (docs/plans/2026-12-25-bms-data-deletion-and-misuse-alerts.md, Part A).
-- A Country Manager asks for it, alone (owner's decision, 2026-12-25). It waits 7 days, can be cancelled until then, and 0118 does the
-- deletion. Holding both `approve_applications` and `records_edit` in the country is what makes somebody its Country Manager here:
-- a System Admin has no `records_edit` and a Case Worker no `approve_applications`.
-- Recovery: forward fix only (add-only).

alter table households add column erased_at timestamptz;

create table erasures (
  id uuid primary key default gen_random_uuid(),
  country_id uuid not null references countries (id),
  household_id uuid not null,
  -- request: the family asked; left: it left the program; rejected: an old rejected application, deleted by the nightly job
  reason text not null check (reason in ('request', 'left', 'rejected')),
  -- waiting: can be cancelled; finishing: the database is done, files or Twilio records are left; done: nothing is left
  status text not null default 'waiting' check (status in ('waiting', 'finishing', 'done', 'cancelled')),
  requested_by uuid references users (id),
  requested_at timestamptz not null default now(),
  run_after timestamptz not null default now() + interval '7 days',
  -- what stopped it on the day (codes of app.erasure_blockers)
  blocked_by text[] not null default '{}',
  cancelled_by uuid references users (id),
  cancelled_at timestamptz,
  erased_at timestamptz,
  done_at timestamptz,
  -- rows per table; never a name, number or file key
  counts jsonb,
  foreign key (household_id, country_id) references households (id, country_id),
  check (reason = 'rejected' or requested_by is not null),
  check ((status = 'cancelled') = (cancelled_at is not null)),
  check ((status in ('finishing', 'done')) = (erased_at is not null)),
  check ((status = 'done') = (done_at is not null))
);
create unique index erasures_one_open on erasures (household_id) where status <> 'cancelled';
create index erasures_due on erasures (run_after) where status in ('waiting', 'finishing');

alter table erasures enable row level security;
alter table erasures force row level security;
create policy country_scope on erasures for select to app_api using (country_id = any (((select app.staff_country_ids())::uuid[])));
create policy worker_read on erasures for select to app_worker using (true);
create policy owner_all on erasures for all to app_owner using (true) with check (true);
revoke all on erasures from public, app_api, app_worker, app_hooks, app_migrator, app_public;
grant select on erasures to app_api, app_worker;
select app.attach_audit('erasures');

-- True only inside app.erase_family: the setting alone is not enough, the code must also run as the owner.
create function app.erasing() returns boolean
language sql stable
set search_path = pg_catalog
as $$ select current_user = 'app_owner' and coalesce(current_setting('app.erasing', true), '') = 'on' $$;

-- What must be settled before a family's data can go. Internal: every country. `clears_on` only where time alone settles it.
create function app.erasure_blockers_internal(p_household uuid) returns table (code text, clears_on date)
language sql stable security definer
set search_path = pg_catalog, pg_temp
as $$
  select 'held_balance', null::date where exists (
    select 1 from public.ledger_accounts a join public.persons p on p.id = a.person_id
     where p.household_id = p_household and a.kind in ('held', 'payout_due') and a.balance_minor <> 0)
  union all
  select 'held_journal', null where exists (
    select 1 from public.field_held_journals j join public.assistance_events e on e.id = j.event_id
     where e.household_id = p_household and j.state in ('held', 'approved'))
  union all
  select 'open_reversal', null where exists (
    select 1 from public.reversal_requests r
      left join public.assistance_events e on e.id = r.event_id
      left join public.ledger_journals l on l.id = r.journal_id
      left join public.persons p on p.id = l.person_id
     where r.status = 'open' and p_household in (e.household_id, p.household_id))
  union all
  select 'event_review', null where exists (
    select 1 from public.assistance_events e
     where e.household_id = p_household and e.status = 'recorded' and (e.flag_needs_review or e.flag_duplicate))
  union all
  select 'open_distribution', null where exists (
    select 1 from public.distribution_recipients r join public.distributions d on d.id = r.distribution_id
     where r.household_id = p_household and r.status <> 'removed' and d.status in ('pending', 'scheduled'))
  union all
  -- phones keep a distribution, with the family's name, until 14 days after its last day
  select 'recent_distribution', max(coalesce(d.late_until, d.date)) + 14
    from public.distribution_recipients r join public.distributions d on d.id = r.distribution_id
   where r.household_id = p_household and d.status in ('closed', 'cancelled')
  having max(coalesce(d.late_until, d.date)) + 14 > (now() at time zone 'utc')::date
$$;

create function app.erasure_blockers(p_household uuid) returns table (code text, clears_on date)
language sql stable security definer
set search_path = pg_catalog, pg_temp
as $$
  select b.code, b.clears_on from public.households h cross join lateral app.erasure_blockers_internal(h.id) b
   where h.id = p_household and h.country_id = any (app.staff_country_ids())
$$;

-- The caller is the Country Manager of that country (see the top), and the country is one of the request's.
create function app.may_erase(p_country uuid) returns boolean
language sql stable security definer
set search_path = pg_catalog, pg_temp
as $$
  select coalesce(p_country = any (app.staff_country_ids()), false)
     and app.staff_has_permission(app.setting_uuid('app.user_id'), p_country, 'approve_applications')
     and app.staff_has_permission(app.setting_uuid('app.user_id'), p_country, 'records_edit')
$$;

create function app.request_erasure(p_household uuid, p_reason text) returns uuid
language plpgsql security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  h public.households;
  v_id uuid;
begin
  select x.* into h from public.households x where x.id = p_household and x.country_id = any (app.staff_country_ids()) for update;
  if not found or not app.may_erase(h.country_id) then
    raise exception 'only the Country Manager deletes a family''s data' using errcode = '42501';
  end if;
  if p_reason is null or p_reason not in ('request', 'left') then
    raise exception 'unknown reason' using errcode = '22023';
  end if;
  if exists (select 1 from app.erasure_blockers_internal(p_household)) then
    raise exception 'erasure_blocked: something about this family is not settled yet' using errcode = 'BR422';
  end if;
  insert into public.erasures (country_id, household_id, reason, requested_by) values (h.country_id, p_household, p_reason, app.setting_uuid('app.user_id'))
  returning id into v_id;
  return v_id;
end $$;

-- True when it was cancelled; false when it had already run or been cancelled.
create function app.cancel_erasure(p_erasure uuid) returns boolean
language plpgsql security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  e public.erasures;
begin
  select x.* into e from public.erasures x where x.id = p_erasure and x.country_id = any (app.staff_country_ids()) for update;
  if not found or not app.may_erase(e.country_id) then
    raise exception 'only the Country Manager cancels the deletion of a family''s data' using errcode = '42501';
  end if;
  if e.status <> 'waiting' then
    return false;
  end if;
  update public.erasures set status = 'cancelled', cancelled_by = app.setting_uuid('app.user_id'), cancelled_at = now(), blocked_by = '{}' where id = p_erasure;
  return true;
end $$;

revoke all on function app.erasing(), app.erasure_blockers_internal(uuid), app.erasure_blockers(uuid), app.may_erase(uuid),
  app.request_erasure(uuid, text), app.cancel_erasure(uuid) from public;
grant execute on function app.erasing() to app_api, app_worker, app_public, app_hooks;
grant execute on function app.erasure_blockers(uuid), app.request_erasure(uuid, text), app.cancel_erasure(uuid) to app_api;
