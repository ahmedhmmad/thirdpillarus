-- Reversals with approvals (Phase 3a, Task 6; plan calls 10 and 11).
-- Check lists copy REVERSAL_TARGETS from packages/shared/src/schemas/money.ts.
--
-- A reversal is a request plus approvals. Who must approve depends on the target (call 10), set here by the insert
-- trigger, never by the caller:
--   pool event           -> Country Manager (needs_manager)
--   held-trust event     -> Country Manager and Finance, two different people
--   journal with no event (receipt, opening balance, payout, conversion) -> Finance (needs_finance)
-- Nobody approves (or rejects) a reversal of an entry they created. The API picks the side from the caller's
-- permissions; app.decide_reversal records it from app.user_id. When the last approval lands, the API writes the
-- reversal event and/or journal in the same transaction and app.complete_reversal checks them and closes the request.
-- Errors the API maps:
--   BR422 'use_event: ...' / 'reversal_not_reversible: ...' / 'already_reversed: ...'   (insert)
--   23505 on reversal_requests_open_event / reversal_requests_open_journal               -> reversal_open
--   BR403 'own_entry: ...' / 'same_approver: ...'; BR409 'reversal_closed: ...' / 'side_done: ...'  (decide)

-- ---- assistance_events.created_by: the session user, whatever the insert says (separation of duties needs it).
create or replace function app.assistance_event_insert_guard() returns trigger
language plpgsql
set search_path = pg_catalog
as $$
declare
  v_user uuid := app.setting_uuid('app.user_id');
begin
  if v_user is null then
    raise exception 'an assistance event needs the logging user (app.user_id is not set)' using errcode = '42501';
  end if;
  new.created_by := v_user;
  if new.status <> 'recorded' then
    raise exception 'a new assistance event must be recorded' using errcode = '23514';
  end if;
  if new.currency <> 'USD' and new.flag_pending_rate <> (new.rate_id is null) then
    raise exception 'flag_pending_rate must be set exactly when rate_id is null' using errcode = '23514';
  end if;
  return new;
end $$;
alter table assistance_events alter column created_by drop default;
alter table assistance_events alter column created_by set not null;

-- ---- reversal requests
create table reversal_requests (
  id uuid primary key default gen_random_uuid(),
  country_id uuid not null references countries (id),
  target text not null check (target in ('event', 'journal')),
  event_id uuid,
  journal_id uuid,
  reason text not null check (length(trim(reason)) >= 10),
  needs_manager boolean not null,
  needs_finance boolean not null,
  manager_approved_by uuid,
  manager_approved_at timestamptz,
  finance_approved_by uuid,
  finance_approved_at timestamptz,
  rejected_by uuid,
  rejected_at timestamptz,
  reject_comment text,
  status text not null default 'open' check (status in ('open', 'done', 'rejected')),
  reversal_event_id uuid,
  reversal_journal_id uuid,
  requested_by uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check ((target = 'event') = (event_id is not null)),
  check ((target = 'journal') = (journal_id is not null)),
  check (needs_manager or needs_finance),
  check ((manager_approved_by is null) = (manager_approved_at is null)),
  check ((finance_approved_by is null) = (finance_approved_at is null)),
  check (manager_approved_by is null or needs_manager),
  check (finance_approved_by is null or needs_finance),
  check (manager_approved_by is null or finance_approved_by is null or manager_approved_by <> finance_approved_by),
  check ((status = 'rejected') = (rejected_by is not null)),
  check ((rejected_by is null) = (rejected_at is null)),
  check (rejected_by is null or length(trim(reject_comment)) > 0),
  check (status <> 'done' or ((not needs_manager or manager_approved_by is not null) and (not needs_finance or finance_approved_by is not null))),
  check ((status = 'done') = (reversal_event_id is not null or reversal_journal_id is not null)),
  unique (id, country_id),
  foreign key (event_id, country_id) references assistance_events (id, country_id),
  foreign key (journal_id, country_id) references ledger_journals (id, country_id),
  foreign key (reversal_event_id, country_id) references assistance_events (id, country_id),
  foreign key (reversal_journal_id, country_id) references ledger_journals (id, country_id)
);
-- One open request per target.
create unique index reversal_requests_open_event on reversal_requests (event_id) where status = 'open';
create unique index reversal_requests_open_journal on reversal_requests (journal_id) where status = 'open';
create index reversal_requests_list on reversal_requests (country_id, status, created_at, id);

-- Insert: the session user requests it, it starts open with no decision, and the approvals it needs come from the target.
create function app.reversal_request_insert_guard() returns trigger
language plpgsql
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
    select ae.funding_source, ae.status, ae.reverses_event_id into e from public.assistance_events ae where ae.id = new.event_id;
    if e is null then
      return new; -- the foreign key reports it
    end if;
    if e.reverses_event_id is not null then
      raise exception 'reversal_not_reversible: event % is itself a reversal', new.event_id using errcode = 'BR422';
    end if;
    if e.status <> 'recorded' then
      raise exception 'already_reversed: event % is already reversed', new.event_id using errcode = 'BR422';
    end if;
    new.needs_manager := true;
    new.needs_finance := e.funding_source = 'held_trust';
  elsif new.target = 'journal' then
    select lj.kind, lj.event_id into j from public.ledger_journals lj where lj.id = new.journal_id;
    if j is null then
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
create trigger reversal_requests_insert_guard before insert on reversal_requests
  for each row execute function app.reversal_request_insert_guard();

-- Update: only inside app.decide_reversal / app.complete_reversal (transaction-local switch). Never deleted.
create function app.reversal_request_guard() returns trigger
language plpgsql
set search_path = pg_catalog
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'reversal requests are permanent' using errcode = '42501';
  end if;
  if coalesce(current_setting('app.reversal_decision', true), '') <> 'on' then
    raise exception 'reversal requests change only through app.decide_reversal' using errcode = '42501';
  end if;
  if old.status <> 'open' then
    raise exception 'reversal request % is closed', old.id using errcode = '42501';
  end if;
  if (to_jsonb(new) - array['manager_approved_by', 'manager_approved_at', 'finance_approved_by', 'finance_approved_at', 'rejected_by',
                             'rejected_at', 'reject_comment', 'status', 'reversal_event_id', 'reversal_journal_id', 'updated_at'])
     is distinct from
     (to_jsonb(old) - array['manager_approved_by', 'manager_approved_at', 'finance_approved_by', 'finance_approved_at', 'rejected_by',
                             'rejected_at', 'reject_comment', 'status', 'reversal_event_id', 'reversal_journal_id', 'updated_at']) then
    raise exception 'reversal requests: only the decision columns change' using errcode = '42501';
  end if;
  if (old.manager_approved_by is not null and new.manager_approved_by is distinct from old.manager_approved_by)
     or (old.finance_approved_by is not null and new.finance_approved_by is distinct from old.finance_approved_by) then
    raise exception 'an approval is set once' using errcode = '42501';
  end if;
  return new;
end $$;
create trigger reversal_requests_guard before update or delete on reversal_requests
  for each row execute function app.reversal_request_guard();
create function app.reversal_request_refuse() returns trigger
language plpgsql
set search_path = pg_catalog
as $$
begin
  raise exception '% is permanent (% not permitted)', tg_table_name, tg_op using errcode = '42501';
end $$;
create trigger reversal_requests_no_truncate before truncate on reversal_requests
  for each statement execute function app.reversal_request_refuse();

-- ---- RLS and grants
alter table reversal_requests enable row level security;
alter table reversal_requests force row level security;
create policy country_scope on reversal_requests for all to app_api, app_public
  using (country_id = any (((select app.staff_country_ids())::uuid[])))
  with check (country_id = any (((select app.staff_country_ids())::uuid[])));
create policy owner_read on reversal_requests for select to app_owner using (true);
create policy owner_update on reversal_requests for update to app_owner using (true) with check (true);
revoke all on reversal_requests from app_api, app_worker, app_hooks, app_migrator, app_public;
grant select, insert on reversal_requests to app_api;

-- ---- definer functions
-- The creator of the entry a request reverses: the event's logger (and, for held trust, its spend journal's poster),
-- or the journal's poster.
create function app.reversal_creators(r public.reversal_requests) returns uuid[]
language sql stable security definer
set search_path = pg_catalog
as $$
  select case when r.target = 'event'
    then array(select e.created_by from public.assistance_events e where e.id = r.event_id
               union select j.created_by from public.ledger_journals j where j.event_id = r.event_id)
    else array(select j.created_by from public.ledger_journals j where j.id = r.journal_id) end
$$;
revoke all on function app.reversal_creators(public.reversal_requests) from public;

-- One decision by the session user on one side ('manager' or 'finance'; the API checks the caller's permission for it).
-- Returns the request's state after it: 'open' (still waiting), 'ready' (every approval present: post now) or 'rejected'.
create function app.decide_reversal(p_request uuid, p_side text, p_decision text, p_comment text) returns text
language plpgsql security definer
set search_path = pg_catalog
as $$
declare
  v_user uuid := app.setting_uuid('app.user_id');
  v_scope uuid[] := app.staff_country_ids();
  r public.reversal_requests;
begin
  if v_user is null then
    raise exception 'a decision needs the deciding user (app.user_id is not set)' using errcode = '42501';
  end if;
  if p_side is null or p_side not in ('manager', 'finance') then
    raise exception 'invalid side %', p_side using errcode = '22023';
  end if;
  if p_decision is null or p_decision not in ('approve', 'reject') then
    raise exception 'invalid decision %', p_decision using errcode = '22023';
  end if;
  select * into r from public.reversal_requests where id = p_request for update;
  if not found or not (r.country_id = any (v_scope)) then
    raise exception 'reversal request % not found', p_request using errcode = 'P0002';
  end if;
  if r.status <> 'open' then
    raise exception 'reversal_closed: reversal request % is %', p_request, r.status using errcode = 'BR409';
  end if;
  if v_user = any (app.reversal_creators(r)) then
    raise exception 'own_entry: you created the entry reversal request % reverses', p_request using errcode = 'BR403';
  end if;
  if v_user = r.manager_approved_by or v_user = r.finance_approved_by then
    raise exception 'same_approver: you already approved reversal request %', p_request using errcode = 'BR403';
  end if;
  if (p_side = 'manager' and not (r.needs_manager and r.manager_approved_by is null))
     or (p_side = 'finance' and not (r.needs_finance and r.finance_approved_by is null)) then
    raise exception 'side_done: the % side of reversal request % is not waiting for a decision', p_side, p_request using errcode = 'BR409';
  end if;

  perform set_config('app.reversal_decision', 'on', true);
  if p_decision = 'reject' then
    if p_comment is null or length(trim(p_comment)) = 0 then
      raise exception 'comment_required: a rejection needs a comment' using errcode = 'BR422';
    end if;
    update public.reversal_requests set status = 'rejected', rejected_by = v_user, rejected_at = now(), reject_comment = p_comment,
      updated_at = now() where id = p_request returning * into r;
  elsif p_side = 'manager' then
    update public.reversal_requests set manager_approved_by = v_user, manager_approved_at = now(), updated_at = now()
     where id = p_request returning * into r;
  else
    update public.reversal_requests set finance_approved_by = v_user, finance_approved_at = now(), updated_at = now()
     where id = p_request returning * into r;
  end if;
  perform set_config('app.reversal_decision', 'off', true);

  if r.status = 'rejected' then
    return 'rejected';
  end if;
  if (not r.needs_manager or r.manager_approved_by is not null) and (not r.needs_finance or r.finance_approved_by is not null) then
    return 'ready';
  end if;
  return 'open';
end $$;
revoke all on function app.decide_reversal(uuid, text, text, text) from public;
grant execute on function app.decide_reversal(uuid, text, text, text) to app_api;

-- Closes a fully approved request once its reversal rows exist (written by the API in this transaction):
--   event target: p_event reverses the event, the event is now reversed, and its spend journal (if any) is reversed by p_journal;
--   journal target: p_journal reverses the journal.
create function app.complete_reversal(p_request uuid, p_event uuid, p_journal uuid) returns void
language plpgsql security definer
set search_path = pg_catalog
as $$
declare
  v_scope uuid[] := app.staff_country_ids();
  r public.reversal_requests;
  v_spend uuid;
begin
  select * into r from public.reversal_requests where id = p_request for update;
  if not found or not (r.country_id = any (v_scope)) then
    raise exception 'reversal request % not found', p_request using errcode = 'P0002';
  end if;
  if r.status <> 'open' then
    raise exception 'reversal_closed: reversal request % is %', p_request, r.status using errcode = 'BR409';
  end if;
  if (r.needs_manager and r.manager_approved_by is null) or (r.needs_finance and r.finance_approved_by is null) then
    raise exception 'not_approved: reversal request % is still waiting for an approval', p_request using errcode = 'BR409';
  end if;
  if r.target = 'event' then
    if not exists (select 1 from public.assistance_events e where e.id = p_event and e.reverses_event_id = r.event_id)
       or not exists (select 1 from public.assistance_events e where e.id = r.event_id and e.status = 'reversed') then
      raise exception 'reversal_missing: event % is not reversed by %', r.event_id, p_event using errcode = 'BR422';
    end if;
    select j.id into v_spend from public.ledger_journals j where j.event_id = r.event_id;
    if v_spend is distinct from (select j.reverses_journal_id from public.ledger_journals j where j.id = p_journal) then
      raise exception 'reversal_missing: the journal of event % is not reversed by %', r.event_id, p_journal using errcode = 'BR422';
    end if;
  else
    if p_event is not null
       or not exists (select 1 from public.ledger_journals j where j.id = p_journal and j.reverses_journal_id = r.journal_id) then
      raise exception 'reversal_missing: journal % is not reversed by %', r.journal_id, p_journal using errcode = 'BR422';
    end if;
  end if;
  perform set_config('app.reversal_decision', 'on', true);
  update public.reversal_requests set status = 'done', reversal_event_id = p_event, reversal_journal_id = p_journal, updated_at = now()
   where id = p_request;
  perform set_config('app.reversal_decision', 'off', true);
end $$;
revoke all on function app.complete_reversal(uuid, uuid, uuid) from public;
grant execute on function app.complete_reversal(uuid, uuid, uuid) to app_api;

select app.attach_audit('reversal_requests');
