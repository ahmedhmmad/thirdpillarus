-- Editing a distribution (Phase 3b, Task 4): items are replaced as a set while it is pending with no recipients (the
-- 0037 guard enforces that), and the partner budgets are replaced as a set until close.
grant update, delete on distribution_items to app_api;
grant delete on distribution_funding to app_api;

-- The grant is not a license to drop the Third Pillar row (the implicit last funder) or to change budgets after close.
create function app.distribution_funding_delete_guard() returns trigger
language plpgsql
set search_path = pg_catalog
as $$
declare
  v_status text;
begin
  if old.partner_id is null then
    raise exception 'the Third Pillar funding row cannot be deleted' using errcode = '23514';
  end if;
  select status into v_status from public.distributions where id = old.distribution_id;
  if v_status in ('closed', 'cancelled') then
    raise exception 'budgets cannot change on a % distribution', v_status using errcode = '23514';
  end if;
  return old;
end $$;
create trigger distribution_funding_delete_guard before delete on distribution_funding
  for each row execute function app.distribution_funding_delete_guard();
