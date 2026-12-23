-- Held zakat handed over offline: the spend waits here, separate from posted double entries, until a Country Manager
-- approves it and Finance posts it (spec sections 5 and 6). The immutable event fixes the amount, person, currency and date.
--   held -> approved -> posted     the spend journal is in the ledger
--   held or approved -> rejected   no journal is ever posted: the event is reversed, or was moved to sadaqah
create table field_held_journals (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null unique,
  country_id uuid not null references countries(id),
  held_at timestamptz not null default now(),
  manager_id uuid references users(id),
  manager_reason text,
  finance_id uuid references users(id),
  finance_reason text,
  journal_id uuid unique,
  rejected_by uuid references users(id),
  reject_reason text,
  -- the sadaqah event that took the place of this one (move to sadaqah)
  sadaqah_event_id uuid unique,
  state text not null default 'held' check (state in ('held','approved','posted','rejected')),
  check (state = 'rejected' or (manager_id is null) = (state = 'held')),
  check ((finance_id is not null) = (state = 'posted')),
  check ((journal_id is not null) = (state = 'posted')),
  check ((rejected_by is not null) = (state = 'rejected')),
  check ((manager_id is null) = (manager_reason is null)),
  check ((finance_id is null) = (finance_reason is null)),
  check ((rejected_by is null) = (reject_reason is null)),
  check (sadaqah_event_id is null or state = 'rejected'),
  check (manager_id <> finance_id),
  foreign key (event_id, country_id) references assistance_events (id, country_id),
  foreign key (journal_id, country_id) references ledger_journals (id, country_id),
  foreign key (sadaqah_event_id, country_id) references assistance_events (id, country_id)
);
create index field_held_journals_waiting on field_held_journals (country_id, event_id) where state in ('held','approved');

-- Only the steps above, each signature written once. Approving and posting also lock the event and need it to be standing
-- with no reversal under way: a post and a reversal at the same time cannot leave a journal for a reversed event.
create function app.field_held_journal_guard() returns trigger
language plpgsql security definer
set search_path = pg_catalog
as $$
declare
  v_status text;
begin
  if tg_op = 'DELETE' then
    raise exception 'held journals are permanent' using errcode = '42501';
  end if;
  if tg_op = 'INSERT' then
    if new.state <> 'held' then
      raise exception 'a new held journal starts held' using errcode = '23514';
    end if;
    return new;
  end if;
  if (to_jsonb(new) - array['state', 'manager_id', 'manager_reason', 'finance_id', 'finance_reason', 'journal_id', 'rejected_by', 'reject_reason', 'sadaqah_event_id'])
     is distinct from (to_jsonb(old) - array['state', 'manager_id', 'manager_reason', 'finance_id', 'finance_reason', 'journal_id', 'rejected_by', 'reject_reason', 'sadaqah_event_id']) then
    raise exception 'held journals: only the decision columns change' using errcode = '42501';
  end if;
  if (old.manager_id is not null and (new.manager_id, new.manager_reason) is distinct from (old.manager_id, old.manager_reason))
     or (old.rejected_by is not null and (new.rejected_by, new.reject_reason) is distinct from (old.rejected_by, old.reject_reason))
     or (old.sadaqah_event_id is not null and new.sadaqah_event_id is distinct from old.sadaqah_event_id) then
    raise exception 'held journals: a decision is written once' using errcode = '42501';
  end if;
  if not ((old.state = 'held' and new.state in ('approved', 'rejected'))
          or (old.state = 'approved' and new.state in ('posted', 'rejected'))
          -- a rejected handover moved to sadaqah only gains the link to its sadaqah event
          or (old.state = 'rejected' and new.state = 'rejected' and old.sadaqah_event_id is null and new.sadaqah_event_id is not null)) then
    raise exception 'held_review_state: a held journal does not go from % to %', old.state, new.state using errcode = 'BR409';
  end if;
  if new.state in ('approved', 'posted') then
    select e.status into v_status from public.assistance_events e where e.id = new.event_id for update;
    if v_status <> 'recorded' then
      raise exception 'held_review_state: event % is reversed', new.event_id using errcode = 'BR409';
    end if;
    if exists (select 1 from public.reversal_requests r where r.event_id = new.event_id and r.status = 'open') then
      raise exception 'held_review_state: event % has an open reversal request', new.event_id using errcode = 'BR409';
    end if;
  end if;
  if new.state = 'posted' and not exists (
    select 1 from public.ledger_journals j where j.id = new.journal_id and j.event_id = new.event_id and j.kind = 'spend') then
    raise exception 'journal % does not pay for event %', new.journal_id, new.event_id using errcode = '23514';
  end if;
  return new;
end $$;
revoke all on function app.field_held_journal_guard() from public;
create trigger field_held_journals_guard before insert or update or delete on field_held_journals
  for each row execute function app.field_held_journal_guard();
create trigger field_held_journals_no_truncate before truncate on field_held_journals
  for each statement execute function app.assistance_refuse();

alter table field_held_journals enable row level security;
alter table field_held_journals force row level security;
revoke all on field_held_journals from public, app_api, app_worker, app_hooks, app_public;
grant select, insert on field_held_journals to app_api;
grant update (manager_id, manager_reason, finance_id, finance_reason, rejected_by, reject_reason, sadaqah_event_id, state, journal_id)
  on field_held_journals to app_api;
create policy held_read on field_held_journals for select to app_api
  using (country_id = any (((select app.staff_country_ids())::uuid[])));
create policy held_update on field_held_journals for update to app_api
  using (country_id = any (((select app.staff_country_ids())::uuid[])))
  with check (country_id = any (((select app.staff_country_ids())::uuid[])));
-- Only a handover of held zakat that waits in Needs review can hold a journal.
create policy held_insert on field_held_journals for insert to app_api with check (
  country_id = any (((select app.staff_country_ids())::uuid[]))
  and exists (select 1 from assistance_events e where e.id = event_id
    and e.country_id = field_held_journals.country_id and e.funding_source = 'held_trust'
    and e.flag_needs_review and e.source = 'distribution')
);
-- app.mark_event_reversed runs as app_owner, which FORCE RLS also binds.
create policy owner_read on field_held_journals for select to app_owner using (true);
create policy owner_update on field_held_journals for update to app_owner using (true) with check (true);

select app.attach_audit('field_held_journals');

-- ---- reversing an event whose zakat was never taken from the held balance
-- Finance approves a reversal only when it takes a journal back (spec section 5): a handover still waiting here has none.
-- The event row is locked first, so a journal posted at the same moment is seen. The definer rights are for that lock:
-- app_api has no UPDATE grant on events. Otherwise unchanged from 0032.
create or replace function app.reversal_request_insert_guard() returns trigger
language plpgsql security definer
set search_path = pg_catalog
as $$
declare
  v_user uuid := app.setting_uuid('app.user_id');
  e record;
  j record;
begin
  if v_user is null then
    raise exception 'a reversal request needs the requesting user (app.user_id is not set)' using errcode = '42501';
  end if;
  new.requested_by := v_user;
  new.status := 'open';
  new.manager_approved_by := null; new.manager_approved_at := null;
  new.finance_approved_by := null; new.finance_approved_at := null;
  new.rejected_by := null; new.rejected_at := null; new.reject_comment := null;
  new.reversal_event_id := null; new.reversal_journal_id := null;
  new.created_at := now(); new.updated_at := now();
  if new.target = 'event' then
    select ae.status, ae.reverses_event_id into e from public.assistance_events ae
     where ae.id = new.event_id and ae.country_id = new.country_id for no key update;
    if not found then
      return new; -- the foreign key reports it
    end if;
    if e.reverses_event_id is not null then
      raise exception 'reversal_not_reversible: event % is itself a reversal', new.event_id using errcode = 'BR422';
    end if;
    if e.status <> 'recorded' then
      raise exception 'already_reversed: event % is already reversed', new.event_id using errcode = 'BR422';
    end if;
    new.needs_manager := true;
    new.needs_finance := exists (select 1 from public.ledger_journals lj where lj.event_id = new.event_id);
  elsif new.target = 'journal' then
    select lj.kind, lj.event_id into j from public.ledger_journals lj where lj.id = new.journal_id and lj.country_id = new.country_id;
    if not found then
      return new;
    end if;
    if j.event_id is not null then
      raise exception 'use_event: journal % pays for event %; reverse the event', new.journal_id, j.event_id using errcode = 'BR422';
    end if;
    if j.kind = 'reversal' then
      raise exception 'reversal_not_reversible: journal % is itself a reversal', new.journal_id using errcode = 'BR422';
    end if;
    if exists (select 1 from public.ledger_journals r where r.reverses_journal_id = new.journal_id) then
      raise exception 'already_reversed: journal % is already reversed', new.journal_id using errcode = 'BR422';
    end if;
    new.needs_manager := false;
    new.needs_finance := true;
  end if;
  return new;
end $$;
revoke all on function app.reversal_request_insert_guard() from public;

-- Nobody approves the reversal of their own entry: on a handover a hub sent, that is also the person who gave the aid, whom
-- created_by does not name. Otherwise unchanged from 0032.
create or replace function app.reversal_creators(r public.reversal_requests) returns uuid[]
language sql stable security definer
set search_path = pg_catalog
as $$
  select case when r.target = 'event'
    then array(select e.created_by from public.assistance_events e where e.id = r.event_id
               union select c.staff_user_id from public.assistance_events e join public.collection_events c on c.id = e.collection_id where e.id = r.event_id
               union select j.created_by from public.ledger_journals j where j.event_id = r.event_id)
    else array(select j.created_by from public.ledger_journals j where j.id = r.journal_id) end
$$;
revoke all on function app.reversal_creators(public.reversal_requests) from public;

-- A reversed event is settled: it leaves Needs review (list and dashboard counts), and zakat still waiting for it is never
-- posted. The flags are cleared with the reason of the reversal; pending_rate stays, because the sweep still needs it
-- (ruling R20). Otherwise unchanged from 0032.
create or replace function app.mark_event_reversed(p_event uuid) returns void
language plpgsql security definer
set search_path = pg_catalog
as $$
declare
  v_scope uuid[] := app.staff_country_ids();
  v_user uuid := app.setting_uuid('app.user_id');
  v_reason text;
  e public.assistance_events;
  v public.assistance_events;
begin
  select * into e from public.assistance_events where id = p_event for update;
  if not found or not (e.country_id = any (v_scope)) then
    raise exception 'assistance event % not found', p_event using errcode = 'P0002';
  end if;
  if e.status <> 'recorded' then
    raise exception 'already_reversed: event % is already reversed', p_event using errcode = 'BR422';
  end if;
  if e.reverses_event_id is not null then
    raise exception 'reversal_not_reversible: event % is itself a reversal', p_event using errcode = 'BR422';
  end if;
  if not app.reversal_approved(p_event, null) then
    raise exception 'not_approved: event % has no fully approved open reversal request', p_event using errcode = 'BR409';
  end if;
  select * into v from public.assistance_events r where r.reverses_event_id = p_event;
  if not found then
    raise exception 'reversal_missing: no reversal event for %', p_event using errcode = 'BR422';
  end if;
  if v.amount_minor <> -e.amount_minor or v.currency <> e.currency or v.person_id <> e.person_id
     or v.rate_id is distinct from e.rate_id or v.usd_per_unit is distinct from e.usd_per_unit
     or v.usd_amount_minor is distinct from -e.usd_amount_minor then
    raise exception 'reversal_mismatch: reversal event % does not mirror event %', v.id, p_event using errcode = 'BR422';
  end if;
  perform set_config('app.reversal', 'on', true);
  update public.assistance_events set status = 'reversed' where id = p_event;
  perform set_config('app.reversal', 'off', true);

  select r.reason into v_reason from public.reversal_requests r where r.event_id = p_event and r.status = 'open';
  if e.flag_needs_review then
    perform app.resolve_event_flag_internal(p_event, 'needs_review', v_reason, v_user);
  end if;
  if e.flag_duplicate then
    perform app.resolve_event_flag_internal(p_event, 'duplicate', v_reason, v_user);
  end if;
  update public.field_held_journals set state = 'rejected', rejected_by = v_user, reject_reason = v_reason
   where event_id = p_event and state in ('held', 'approved');
end $$;

-- A family waits again only when none of its collections stands: with the first one reversed, a second one (still to be decided,
-- kept, or moved to sadaqah) means the aid was given, and "waiting" would offer it again. The caller holds the recipient lock.
-- Otherwise unchanged from 0040.
create or replace function app.mark_collection_reversed(p_collection uuid) returns void
language plpgsql security definer
set search_path = pg_catalog
as $$
declare
  v_scope uuid[] := app.staff_country_ids();
  c public.collection_events;
begin
  select * into c from public.collection_events where id = p_collection for update;
  if not found or not (c.country_id = any (v_scope)) then
    raise exception 'collection % not found', p_collection using errcode = 'P0002';
  end if;
  if c.reversed then
    raise exception 'already_reversed: collection % is already reversed', p_collection using errcode = 'BR422';
  end if;
  if not exists (select 1 from public.collection_reversals r where r.collection_id = p_collection) then
    raise exception 'reversal_missing: no collection reversal row for %', p_collection using errcode = 'BR422';
  end if;
  if exists (select 1 from public.assistance_events e
              where e.collection_id = p_collection and e.reverses_event_id is null and e.status <> 'reversed') then
    raise exception 'reversal_missing: an event of collection % is not reversed', p_collection using errcode = 'BR422';
  end if;
  update public.collection_events set reversed = true where id = p_collection;
  if exists (select 1 from public.collection_events x where x.recipient_id = c.recipient_id and not x.reversed) then
    return;
  end if;
  update public.distribution_recipients set status = 'waiting' where id = c.recipient_id and status = 'collected';
  if found then
    update public.distributions set recipients_collected = greatest(recipients_collected - 1, 0) where id = c.distribution_id;
  end if;
end $$;
revoke all on function app.mark_collection_reversed(uuid) from public;
grant execute on function app.mark_collection_reversed(uuid) to app_api;

-- Events reversed before this rule still count as waiting: clear them the same way.
do $$
declare
  r record;
begin
  for r in
    select e.id, f.flag, coalesce(q.reason, 'event reversed') as reason
      from public.assistance_events e
      cross join lateral (values ('needs_review', e.flag_needs_review), ('duplicate', e.flag_duplicate)) as f (flag, is_set)
      left join public.reversal_requests q on q.event_id = e.id and q.status = 'done'
     where e.status = 'reversed' and f.is_set
  loop
    perform app.resolve_event_flag_internal(r.id, r.flag, r.reason, null);
  end loop;
end $$;

-- The dashboard counts the events the Needs review list shows: a reversed event and its reversal row are left out, also while
-- both wait for a rate. Otherwise unchanged from 0074 (one condition in the attention counts).
create or replace function app.report_figures_internal(p_country uuid, p_from date, p_to date) returns jsonb
language plpgsql stable security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_tz text;
  v_today date;
  v_adults bigint; v_deps bigint; v_unknown bigint; v_families bigint;
  v_attention jsonb;
  v_reg jsonb; v_apps jsonb; v_assist jsonb; v_reach jsonb; v_partners jsonb;
  v_staff uuid[]; v_programs uuid[]; v_pp jsonb;
begin
  select c.time_zone into v_tz from public.countries c where c.id = p_country;
  if not found then
    raise exception 'country % not found', p_country using errcode = 'P0002';
  end if;
  v_today := (now() at time zone v_tz)::date;

  -- 4.1 current: ages on today in the country's zone
  select count(*) filter (where p.dob is not null and date_part('year', age(v_today, p.dob)) >= 18),
         count(*) filter (where p.dob is not null and date_part('year', age(v_today, p.dob)) < 18),
         count(*) filter (where p.dob is null)
    into v_adults, v_deps, v_unknown
    from public.persons p
    join public.households h on h.id = p.household_id and h.country_id = p_country
   where p.country_id = p_country and h.status in ('active', 'active_imported') and not p.deceased;
  select count(*) into v_families from public.households h
   where h.country_id = p_country and h.status in ('active', 'active_imported');

  v_attention := (
    select jsonb_build_object(
      'openReview', jsonb_build_object(
        'application', count(*) filter (where r.kind = 'application'),
        'missing_documents', count(*) filter (where r.kind = 'missing_documents'),
        'safeguarding_visit', count(*) filter (where r.kind = 'safeguarding_visit'),
        'zakat_review', count(*) filter (where r.kind = 'zakat_review')))
      from public.review_items r where r.country_id = p_country and r.status = 'open');
  v_attention := v_attention || (
    select jsonb_build_object(
      'assistanceNeedsReview', count(*) filter (where e.flag_needs_review),
      'duplicates', count(*) filter (where e.flag_duplicate),
      'pendingRateEvents', count(*) filter (where e.flag_pending_rate))
      from public.assistance_events e
     where e.country_id = p_country and e.status = 'recorded' and e.reverses_event_id is null
       and (e.flag_needs_review or e.flag_duplicate or e.flag_pending_rate));
  v_attention := v_attention || jsonb_build_object(
    'messageProblems', (select count(distinct r.household_id) from public.review_items r
                         where r.country_id = p_country and r.status = 'open' and r.kind = 'message_problem'),
    'reversalRequests', (select count(*) from public.reversal_requests q where q.country_id = p_country and q.status = 'open'),
    'distributionsWithoutSheet', (
      select count(*) from public.distributions d
       where d.country_id = p_country and d.status = 'closed' and d.closed_without_sheet
         and not exists (select 1 from public.signed_sheets s where s.distribution_id = d.id and s.country_id = p_country and s.removed_at is null)));

  -- 4.2 period: registrations (local approval date; local creation date for imported families)
  select jsonb_build_object('newFamilies', count(distinct h.id),
                            'newAdults', count(p.id) filter (where p.dob is not null and date_part('year', age(v_today, p.dob)) >= 18))
    into v_reg
    from public.households h
    left join public.persons p on p.household_id = h.id and p.country_id = p_country and not p.deceased
   where h.country_id = p_country and h.status in ('active', 'active_imported')
     and (case when h.status = 'active_imported' then (h.created_at at time zone v_tz)::date
               else (h.approved_at at time zone v_tz)::date end) between p_from and p_to;

  -- applications: received by local creation date; decided by local decision date. Auto-settled items have no decision key.
  select jsonb_build_object(
      'received', count(*) filter (where (r.created_at at time zone v_tz)::date between p_from and p_to),
      'approved', count(*) filter (where dd.d = 'approve'),
      'waitingList', count(*) filter (where dd.d = 'waiting_list'),
      'denied', count(*) filter (where dd.d = 'deny'),
      'secondsApproved', coalesce(sum(extract(epoch from r.decided_at - r.created_at)) filter (where dd.d = 'approve'), 0)::bigint,
      'secondsWaitingList', coalesce(sum(extract(epoch from r.decided_at - r.created_at)) filter (where dd.d = 'waiting_list'), 0)::bigint,
      'secondsDenied', coalesce(sum(extract(epoch from r.decided_at - r.created_at)) filter (where dd.d = 'deny'), 0)::bigint)
    into v_apps
    from public.review_items r
    cross join lateral (select case when r.status = 'done' and (r.decided_at at time zone v_tz)::date between p_from and p_to
                                    then r.decision ->> 'decision' end as d) dd
   where r.country_id = p_country and r.kind = 'application';

  -- assistance: an original has no reverses_event_id, a reversal has one
  select jsonb_build_object(
      'events', count(*) filter (where e.reverses_event_id is null),
      'reversalEvents', count(*) filter (where e.reverses_event_id is not null),
      'pendingRateEvents', count(*) filter (where e.reverses_event_id is null and e.flag_pending_rate),
      'grossUsdMinor', coalesce(sum(e.usd_amount_minor) filter (where e.reverses_event_id is null), 0)::text,
      'reversedUsdMinor', coalesce(sum(abs(e.usd_amount_minor)) filter (where e.reverses_event_id is not null), 0)::text,
      'netUsdMinor', (coalesce(sum(e.usd_amount_minor) filter (where e.reverses_event_id is null), 0)
                      - coalesce(sum(abs(e.usd_amount_minor)) filter (where e.reverses_event_id is not null), 0))::text),
    coalesce(array_agg(distinct e.created_by) filter (where e.reverses_event_id is null and e.created_by is not null), '{}'),
    coalesce(array_agg(distinct e.program_id) filter (where e.reverses_event_id is null), '{}')
    into v_assist, v_staff, v_programs
    from public.assistance_events e
   where e.country_id = p_country and (case when e.reverses_event_id is null then e.event_date else (e.created_at at time zone v_tz)::date end) between p_from and p_to;
  v_assist := v_assist || jsonb_build_object(
    'staff', cardinality(v_staff),
    'programs', cardinality(v_programs),
    'byProgram', (
      select coalesce(jsonb_agg(jsonb_build_object('programId', x.program_id, 'nameEn', pr.name_en, 'nameAr', pr.name_ar,
                                                   'events', x.events, 'netUsdMinor', x.net::text) order by pr.name_en, x.program_id), '[]')
        from (select e.program_id, count(*) filter (where e.reverses_event_id is null) as events,
                     coalesce(sum(e.usd_amount_minor) filter (where e.reverses_event_id is null), 0)
                       - coalesce(sum(abs(e.usd_amount_minor)) filter (where e.reverses_event_id is not null), 0) as net
                from public.assistance_events e
               where e.country_id = p_country and (case when e.reverses_event_id is null then e.event_date else (e.created_at at time zone v_tz)::date end) between p_from and p_to
               group by e.program_id) x
        join public.programs pr on pr.id = x.program_id),
    'byCurrency', (
      select coalesce(jsonb_agg(jsonb_build_object('currency', x.currency, 'grossMinor', x.gross::text, 'reversedMinor', x.reversed::text, 'netMinor', x.net::text)
                                order by x.currency), '[]')
        from (select e.currency::text as currency,
                     coalesce(sum(e.amount_minor) filter (where e.reverses_event_id is null), 0) as gross,
                     coalesce(sum(-e.amount_minor) filter (where e.reverses_event_id is not null), 0) as reversed,
                     coalesce(sum(e.amount_minor) filter (where e.reverses_event_id is null), 0)
                       - coalesce(sum(-e.amount_minor) filter (where e.reverses_event_id is not null), 0) as net
                from public.assistance_events e
               where e.country_id = p_country and (case when e.reverses_event_id is null then e.event_date else (e.created_at at time zone v_tz)::date end) between p_from and p_to
               group by e.currency) x));

  -- reach: people of effective events only (original, in the period, no reversal row points at it), ages on p_to
  with eff as (
    select distinct e.person_id from public.assistance_events e
     where e.country_id = p_country and e.event_date between p_from and p_to and e.reverses_event_id is null
       and not exists (select 1 from public.assistance_events r where r.country_id = p_country and r.reverses_event_id = e.id)),
  served as (
    select distinct p.household_id from public.persons p join eff on eff.person_id = p.id where p.country_id = p_country),
  mem as (
    select p.gender, case when p.dob is null then null else greatest(date_part('year', age(p_to, p.dob)), 0) end as yrs
      from public.persons p join served s on s.household_id = p.household_id
     where p.country_id = p_country and not p.deceased)
  select jsonb_build_object(
      'directBeneficiaries', (select count(*) from eff),
      'householdsServed', (select count(*) from served),
      'householdMembersReached', count(*),
      'gender', jsonb_build_object('female', count(*) filter (where gender = 'female'), 'male', count(*) filter (where gender = 'male'),
                                   'unknown', count(*) filter (where gender is null)),
      'age', jsonb_build_object(
        'a0_5', count(*) filter (where yrs <= 5), 'a6_12', count(*) filter (where yrs between 6 and 12),
        'a13_17', count(*) filter (where yrs between 13 and 17), 'a18_35', count(*) filter (where yrs between 18 and 35),
        'a36_59', count(*) filter (where yrs between 36 and 59), 'a60', count(*) filter (where yrs >= 60),
        'unknown', count(*) filter (where yrs is null)))
    into v_reach from mem;

  -- 4.3 all time: this country's closed distributions, the run each closed on, one row per partner
  with al as (
    select f.partner_id, d.id as distribution_id, a.household_id, e.person_id, e.usd_amount_minor
      from public.distribution_allocations a
      join public.distribution_funding f on f.id = a.funding_id and f.partner_id is not null
      join public.distributions d on d.id = a.distribution_id and d.country_id = p_country and d.status = 'closed' and a.run_no = d.allocation_run
      join public.assistance_events e on e.id = a.event_id and e.country_id = p_country and e.status = 'recorded'
     where a.country_id = p_country),
  agg as (
    select al.partner_id, count(distinct al.distribution_id) as distributions, count(distinct al.household_id) as families,
           count(distinct al.person_id) as people, coalesce(sum(al.usd_amount_minor), 0) as usd
      from al group by al.partner_id)
  select coalesce(jsonb_agg(jsonb_build_object(
           'partnerId', agg.partner_id, 'name', pt.name, 'country', coalesce(pt.country, ''),
           'programs', (select count(*) from public.program_partners pp where pp.partner_id = agg.partner_id),
           'distributions', agg.distributions, 'families', agg.families, 'people', agg.people, 'usdMinor', agg.usd::text)
         order by pt.name, agg.partner_id), '[]'),
         coalesce((select jsonb_object_agg(g.partner_id::text, g.programs)
                     from (select pp.partner_id, jsonb_agg(pp.program_id order by pp.program_id) as programs
                             from public.program_partners pp where pp.partner_id in (select agg2.partner_id from agg agg2) group by pp.partner_id) g), '{}')
    into v_partners, v_pp
    from agg join public.partners pt on pt.id = agg.partner_id;

  return jsonb_build_object(
    'calcVersion', app.report_calc_version(),
    'current', jsonb_build_object(
      'activeFamilies', v_families, 'activeAdults', v_adults, 'dependents', v_deps, 'ageUnknown', v_unknown,
      'applicationsPending', (v_attention -> 'openReview' ->> 'application')::bigint,
      'attention', v_attention),
    'period', jsonb_build_object('registrations', v_reg, 'applications', v_apps, 'assistance', v_assist, 'reach', v_reach),
    'allTime', jsonb_build_object('partners', v_partners),
    'distinct', jsonb_build_object('staffIds', to_jsonb(v_staff), 'programIds', to_jsonb(v_programs), 'partnerProgramIds', v_pp));
end $$;
revoke all on function app.report_figures_internal(uuid, date, date) from public;
