-- Wakalah revocation with payout (Phase 3a, Task 7). Ruling R21: a new wakalah recorded for a person whose held
-- accounts were closed (plan call 11: last wakalah revoked and the balance paid out) reopens them. The API calls
-- app.reopen_held_accounts from the wakalah create path, in the same transaction as the insert.
--
-- closed_at now changes in two ways only: null -> now() inside app.close_held_accounts, and value -> null inside
-- app.reopen_held_accounts. The account guard of 0031 is replaced to allow the second; nothing else changes.

create or replace function app.ledger_account_guard() returns trigger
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
    if not (
         (coalesce(current_setting('app.ledger_close', true), '') = 'on' and old.closed_at is null)
      or (coalesce(current_setting('app.ledger_reopen', true), '') = 'on' and old.closed_at is not null and new.closed_at is null)
    ) then
      raise exception 'closed_at changes only through app.close_held_accounts and app.reopen_held_accounts' using errcode = '42501';
    end if;
  end if;
  return new;
end $$;

-- Reopen every closed held account of a person (ruling R21). A closed account has a zero balance (close_held_accounts
-- refuses otherwise), so reopening moves no money. No closed account: nothing changes.
create function app.reopen_held_accounts(p_person uuid) returns void
language plpgsql security definer
set search_path = pg_catalog
as $$
declare
  v_scope uuid[] := app.staff_country_ids();
  v_country uuid;
begin
  select p.country_id into v_country from public.persons p where p.id = p_person;
  if v_country is null or not (v_country = any (v_scope)) then
    raise exception 'person % is not in your countries', p_person using errcode = '42501';
  end if;
  perform set_config('app.ledger_reopen', 'on', true);
  update public.ledger_accounts set closed_at = null
   where person_id = p_person and kind = 'held' and closed_at is not null;
  perform set_config('app.ledger_reopen', 'off', true);
end $$;
revoke all on function app.reopen_held_accounts(uuid) from public;
grant execute on function app.reopen_held_accounts(uuid) to app_api;
