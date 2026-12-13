-- Held-zakat ledger (Phase 3a, Task 3): double entry, per person and currency, for zakat held in trust (held_trust).
-- Check lists copy JOURNAL_KINDS from packages/shared/src/schemas/money.ts and WAKALAH_SCOPES from
-- packages/shared/src/schemas/families.ts. Account kinds and the sign convention are plan call 9: a person's balance is
-- the sum of its entries; a receipt is held +X / zakat_received -X.
--
-- Journals and entries are add-only. Account rows change only through definer code:
--   the cached balance (held, payout_due) is kept by the AFTER INSERT trigger on ledger_entries;
--   closed_at is set once by app.close_held_accounts (plan call 11).
-- Errors the API maps (Task 4):
--   23514 on constraint ledger_accounts_balance_nonneg   -> insufficient_balance
--   23514 'journal_unbalanced: ...' (constraint ledger_journal_balanced)
--   BR409 'account_closed: ...'                           -> account_closed
--   BR409 'held_balance: ...'                             (close_held_accounts with money still held)

create table ledger_accounts (
  id uuid primary key default gen_random_uuid(),
  country_id uuid not null references countries (id),
  kind text not null check (kind in ('held', 'payout_due', 'zakat_received', 'zakat_paid_out', 'fx')),
  person_id uuid,
  currency char(3) not null references currencies (code),
  -- cached sum of the account's entries; person kinds only
  balance_minor bigint,
  closed_at timestamptz,
  created_at timestamptz not null default now(),
  -- person kinds have a person and a cached balance; organization kinds have neither
  constraint ledger_accounts_person check ((kind in ('held', 'payout_due')) = (person_id is not null)),
  constraint ledger_accounts_cached check ((kind in ('held', 'payout_due')) = (balance_minor is not null)),
  constraint ledger_accounts_balance_nonneg check (balance_minor >= 0),
  -- only a held account is closed (when its last wakalah is revoked and the balance paid out)
  constraint ledger_accounts_closed check (closed_at is null or kind = 'held'),
  constraint ledger_accounts_key unique nulls not distinct (country_id, kind, person_id, currency),
  unique (id, country_id),
  foreign key (person_id, country_id) references persons (id, country_id)
);
create index ledger_accounts_person on ledger_accounts (person_id) where person_id is not null;

create table ledger_journals (
  id uuid primary key default gen_random_uuid(),
  country_id uuid not null references countries (id),
  kind text not null check (kind in ('receipt', 'spend', 'payout', 'conversion', 'reversal', 'opening_balance')),
  person_id uuid not null,
  -- the assistance event a spend pays for
  event_id uuid unique,
  reverses_journal_id uuid unique,
  -- a donor reference code such as D-2214, never a name or other personal detail
  donor_ref text check (donor_ref ~ '^[A-Z]{1,4}-[0-9]{1,8}$'),
  source_ref text check (length(trim(source_ref)) > 0),
  scope text check (scope in ('orphan', 'rent', 'school', 'other')),
  rate_id uuid references rates (id),
  memo text,
  -- the posting user, always app.user_id: set by the stamp trigger whatever the insert says (Task 6: nobody approves
  -- a reversal of their own entry)
  created_by uuid not null,
  -- set to the transaction time on insert (lines may only be added in the journal's own transaction)
  created_at timestamptz not null default now(),
  check (kind <> 'receipt' or donor_ref is not null),
  check (kind <> 'opening_balance' or source_ref is not null),
  check ((kind = 'reversal') = (reverses_journal_id is not null)),
  unique (id, country_id),
  foreign key (person_id, country_id) references persons (id, country_id),
  foreign key (event_id, country_id) references assistance_events (id, country_id),
  foreign key (reverses_journal_id, country_id) references ledger_journals (id, country_id)
);
create index ledger_journals_person on ledger_journals (country_id, person_id, created_at desc, id);

create table ledger_entries (
  id uuid primary key default gen_random_uuid(),
  country_id uuid not null references countries (id),
  journal_id uuid not null,
  account_id uuid not null,
  currency char(3) not null references currencies (code),
  amount_minor bigint not null check (amount_minor <> 0),
  foreign key (journal_id, country_id) references ledger_journals (id, country_id),
  foreign key (account_id, country_id) references ledger_accounts (id, country_id)
);
create index ledger_entries_journal on ledger_entries (journal_id);
-- account statements
create index ledger_entries_account on ledger_entries (account_id, id);

-- ---- journals: created_by is the session user and created_at the transaction time, whatever the insert says.
create function app.ledger_journal_stamp() returns trigger
language plpgsql
set search_path = pg_catalog
as $$
declare
  v_user uuid := app.setting_uuid('app.user_id');
begin
  if v_user is null then
    raise exception 'a journal needs the posting user (app.user_id is not set)' using errcode = '42501';
  end if;
  new.created_by := v_user;
  new.created_at := now();
  return new;
end $$;
create trigger ledger_journals_stamp before insert on ledger_journals
  for each row execute function app.ledger_journal_stamp();

-- ---- entries: same currency as the account, a person account of the journal's person, and only into a journal
-- created in this transaction. Definer: reads the journal and account whatever the session scope (the composite FKs
-- still bind both to the entry's country).
create function app.ledger_entry_check() returns trigger
language plpgsql security definer
set search_path = pg_catalog
as $$
declare
  j record;
  a record;
begin
  select lj.person_id, lj.created_at into j from public.ledger_journals lj where lj.id = new.journal_id;
  select la.kind, la.person_id, la.currency into a from public.ledger_accounts la where la.id = new.account_id;
  if j is null or a is null then
    return new; -- the foreign keys report it
  end if;
  if j.created_at <> now() then
    raise exception 'journal_closed: journal % was posted in an earlier transaction', new.journal_id using errcode = '42501';
  end if;
  if new.currency <> a.currency then
    raise exception 'currency_mismatch: a % entry on a % account', new.currency, a.currency using errcode = '23514';
  end if;
  if a.person_id is not null and a.person_id <> j.person_id then
    raise exception 'account_person_mismatch: account % belongs to another person than journal %', new.account_id, new.journal_id
      using errcode = '23514';
  end if;
  return new;
end $$;
revoke all on function app.ledger_entry_check() from public;
create trigger ledger_entries_check before insert on ledger_entries
  for each row execute function app.ledger_entry_check();

-- ---- cached balance: add each entry to its held / payout_due account. The UPDATE row-locks the account, so concurrent
-- postings queue; the CHECK ledger_accounts_balance_nonneg refuses an overdraft; the account guard refuses a closed one.
create function app.ledger_apply_balance() returns trigger
language plpgsql security definer
set search_path = pg_catalog
as $$
begin
  perform set_config('app.ledger_balance', 'on', true);
  update public.ledger_accounts set balance_minor = balance_minor + new.amount_minor
   where id = new.account_id and balance_minor is not null;
  perform set_config('app.ledger_balance', 'off', true);
  return null;
end $$;
revoke all on function app.ledger_apply_balance() from public;
create trigger ledger_entries_balance after insert on ledger_entries
  for each row execute function app.ledger_apply_balance();

-- ---- balance per currency, checked at commit: at least two lines, and the lines of each currency sum to zero.
create function app.ledger_journal_balanced() returns trigger
language plpgsql security definer
set search_path = pg_catalog
as $$
declare
  -- the journal row's id, or the entry row's journal_id (to_jsonb: plpgsql cannot name a field the row type lacks)
  v_journal uuid := (to_jsonb(new) ->> case when tg_table_name = 'ledger_journals' then 'id' else 'journal_id' end)::uuid;
  v_lines int;
  v_currency text;
begin
  select count(*) into v_lines from public.ledger_entries e where e.journal_id = v_journal;
  if v_lines < 2 then
    raise exception 'journal_unbalanced: journal % has % line(s); at least 2 are needed', v_journal, v_lines
      using errcode = '23514', constraint = 'ledger_journal_balanced';
  end if;
  select e.currency into v_currency from public.ledger_entries e where e.journal_id = v_journal
   group by e.currency having sum(e.amount_minor) <> 0 limit 1;
  if v_currency is not null then
    raise exception 'journal_unbalanced: the % lines of journal % do not sum to zero', v_currency, v_journal
      using errcode = '23514', constraint = 'ledger_journal_balanced';
  end if;
  return null;
end $$;
revoke all on function app.ledger_journal_balanced() from public;
create constraint trigger ledger_journals_balanced after insert on ledger_journals
  deferrable initially deferred for each row execute function app.ledger_journal_balanced();
create constraint trigger ledger_entries_balanced after insert on ledger_entries
  deferrable initially deferred for each row execute function app.ledger_journal_balanced();

-- ---- account guard: binds every role (app_api has no UPDATE or DELETE grant at all).
-- balance_minor changes only inside the balance trigger (nested trigger plus a transaction-local switch);
-- closed_at goes null -> value once, only inside app.close_held_accounts; nothing else changes.
create function app.ledger_account_guard() returns trigger
language plpgsql
set search_path = pg_catalog
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'ledger accounts are permanent' using errcode = '42501';
  end if;
  if (to_jsonb(new) - array['balance_minor', 'closed_at']) is distinct from (to_jsonb(old) - array['balance_minor', 'closed_at']) then
    raise exception 'ledger accounts: only the balance and closed_at change' using errcode = '42501';
  end if;
  if new.balance_minor is distinct from old.balance_minor then
    if not (pg_trigger_depth() > 1 and coalesce(current_setting('app.ledger_balance', true), '') = 'on') then
      raise exception 'the balance changes only by posting entries' using errcode = '42501';
    end if;
    if old.closed_at is not null then
      raise exception 'account_closed: account % was closed at %', old.id, old.closed_at using errcode = 'BR409';
    end if;
  end if;
  if new.closed_at is distinct from old.closed_at then
    if not (coalesce(current_setting('app.ledger_close', true), '') = 'on' and old.closed_at is null) then
      raise exception 'closed_at is set once, through app.close_held_accounts' using errcode = '42501';
    end if;
  end if;
  return new;
end $$;
create trigger ledger_accounts_guard before update or delete on ledger_accounts
  for each row execute function app.ledger_account_guard();

create function app.ledger_refuse() returns trigger
language plpgsql
set search_path = pg_catalog
as $$
begin
  raise exception '% is add-only (% not permitted)', tg_table_name, tg_op using errcode = '42501';
end $$;
create trigger ledger_accounts_no_truncate before truncate on ledger_accounts
  for each statement execute function app.ledger_refuse();
create trigger ledger_journals_immutable before update or delete on ledger_journals
  for each row execute function app.ledger_refuse();
create trigger ledger_journals_no_truncate before truncate on ledger_journals
  for each statement execute function app.ledger_refuse();
create trigger ledger_entries_immutable before update or delete on ledger_entries
  for each row execute function app.ledger_refuse();
create trigger ledger_entries_no_truncate before truncate on ledger_entries
  for each statement execute function app.ledger_refuse();

-- ---- RLS and grants
do $$
declare t text;
begin
  foreach t in array array['ledger_accounts', 'ledger_journals', 'ledger_entries'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format($p$create policy country_scope on %I for all to app_api, app_public
      using (country_id = any (((select app.staff_country_ids())::uuid[])))
      with check (country_id = any (((select app.staff_country_ids())::uuid[])))$p$, t);
    execute format('create policy owner_read on %I for select to app_owner using (true)', t);
    execute format('revoke all on %I from app_api, app_worker, app_hooks, app_migrator, app_public', t);
  end loop;
end $$;
-- The definer functions run as app_owner, which FORCE RLS also binds.
create policy owner_insert on ledger_accounts for insert to app_owner with check (true);
create policy owner_update on ledger_accounts for update to app_owner using (true) with check (true);
grant select, insert on ledger_journals, ledger_entries to app_api;
-- Accounts are created by app.ensure_account and changed only by the triggers and app.close_held_accounts.
grant select on ledger_accounts to app_api;

-- ---- definer functions
-- Insert-or-select an account in a country of the session's scope. Person kinds start at a balance of 0.
create function app.ensure_account(p_country uuid, p_kind text, p_person uuid, p_currency char(3)) returns uuid
language plpgsql security definer
set search_path = pg_catalog
as $$
declare
  v_scope uuid[] := app.staff_country_ids();
  v_id uuid;
begin
  if p_country is null or not (p_country = any (v_scope)) then
    raise exception 'country % is not in your countries', p_country using errcode = '42501';
  end if;
  select a.id into v_id from public.ledger_accounts a
   where a.country_id = p_country and a.kind = p_kind and a.currency = p_currency
     and (a.person_id = p_person or (a.person_id is null and p_person is null));
  if v_id is not null then
    return v_id;
  end if;
  insert into public.ledger_accounts (country_id, kind, person_id, currency, balance_minor)
  values (p_country, p_kind, p_person, p_currency, case when p_kind in ('held', 'payout_due') then 0 end)
  on conflict on constraint ledger_accounts_key do nothing
  returning id into v_id;
  if v_id is null then -- a concurrent call inserted it first
    select a.id into v_id from public.ledger_accounts a
     where a.country_id = p_country and a.kind = p_kind and a.currency = p_currency
       and (a.person_id = p_person or (a.person_id is null and p_person is null));
  end if;
  return v_id;
end $$;
revoke all on function app.ensure_account(uuid, text, uuid, char) from public;
grant execute on function app.ensure_account(uuid, text, uuid, char) to app_api;

-- Close every held account of a person (plan call 11), after the payout journals posted in the same transaction.
-- Refused while any open held account still has money; an account already closed keeps its closed_at.
create function app.close_held_accounts(p_person uuid) returns void
language plpgsql security definer
set search_path = pg_catalog
as $$
declare
  v_scope uuid[] := app.staff_country_ids();
  v_country uuid;
  v_left text;
begin
  select p.country_id into v_country from public.persons p where p.id = p_person;
  if v_country is null or not (v_country = any (v_scope)) then
    raise exception 'person % is not in your countries', p_person using errcode = '42501';
  end if;
  perform 1 from public.ledger_accounts a where a.person_id = p_person and a.kind = 'held' order by a.id for no key update;
  select string_agg(a.currency || ' ' || a.balance_minor, ', ' order by a.currency) into v_left
    from public.ledger_accounts a
   where a.person_id = p_person and a.kind = 'held' and a.closed_at is null and a.balance_minor <> 0;
  if v_left is not null then
    raise exception 'held_balance: person % still has money held (%)', p_person, v_left using errcode = 'BR409';
  end if;
  perform set_config('app.ledger_close', 'on', true);
  update public.ledger_accounts set closed_at = now()
   where person_id = p_person and kind = 'held' and closed_at is null;
  perform set_config('app.ledger_close', 'off', true);
end $$;
revoke all on function app.close_held_accounts(uuid) from public;
grant execute on function app.close_held_accounts(uuid) to app_api;

-- Row-lock accounts before posting (Task 4: person accounts, ordered by id, so concurrent postings queue). app_api has
-- no UPDATE grant, and PostgreSQL needs one for a locking SELECT, so the lock is taken here.
create function app.lock_ledger_accounts(p_ids uuid[]) returns void
language plpgsql security definer
set search_path = pg_catalog
as $$
declare
  v_scope uuid[] := app.staff_country_ids();
begin
  if cardinality(v_scope) = 0 or exists (
       select 1 from unnest(coalesce(p_ids, '{}'::uuid[])) as i (id)
        where not exists (select 1 from public.ledger_accounts a where a.id = i.id and a.country_id = any (v_scope))) then
    raise exception 'ledger accounts outside your countries' using errcode = '42501';
  end if;
  perform 1 from public.ledger_accounts a where a.id = any (p_ids) order by a.id for no key update;
end $$;
revoke all on function app.lock_ledger_accounts(uuid[]) from public;
grant execute on function app.lock_ledger_accounts(uuid[]) to app_api;

select app.attach_audit('ledger_accounts');
select app.attach_audit('ledger_journals');
select app.attach_audit('ledger_entries');
