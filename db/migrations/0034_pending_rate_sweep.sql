-- The pending-rate sweep (Phase 3a, Task 8; ruling R22 numbers it 0034).
-- An event saved without a confirmed rate carries flag_pending_rate and no USD value. Once Finance confirms a rate on or
-- before its date, the worker (job money.pending-rate-sweep) calls app.sweep_pending_rates, which clears the flag and
-- sets the USD value once through app.resolve_event_flag_internal (0032), never by updating the events itself.
-- The worker has no user: resolved_by is null (system) on the event_resolutions rows and in the audit.

-- Every event in p_currency (all currencies when null) flagged pending_rate with a confirmed rate on or before its date,
-- resolved with the reason 'rate confirmed'. The rate rule is resolve_event_flag_internal's: a global rate, not replaced
-- by a confirmed correction. A row already resolved in this sweep as the reversal partner of another (ruling R20), or by
-- a concurrent sweep, is skipped. Any other failure on one event is logged as a warning by event id and the run goes on. Returns the number of the matching events that are now resolved.
create function app.sweep_pending_rates(p_currency char(3)) returns integer
language plpgsql security definer
set search_path = pg_catalog
as $$
declare
  v_ids uuid[];
  v_id uuid;
begin
  select coalesce(array_agg(e.id order by e.event_date, e.id), '{}') into v_ids
    from public.assistance_events e
   where e.flag_pending_rate
     and (p_currency is null or e.currency = p_currency)
     and exists (select 1 from public.rates r
                  where r.currency = e.currency and r.country_id is null and r.status = 'confirmed' and r.rate_date <= e.event_date
                    and not exists (select 1 from public.rates s where s.supersedes_id = r.id and s.status = 'confirmed'));
  foreach v_id in array v_ids loop
    if exists (select 1 from public.assistance_events e where e.id = v_id and e.flag_pending_rate) then
      begin
        perform app.resolve_event_flag_internal(v_id, 'pending_rate', 'rate confirmed', null);
      exception when others then
        -- cleared since the check (a concurrent sweep): nothing left to do for this row
        if sqlstate = 'BR422' and sqlerrm like 'flag_not_set:%' then
          null;
        else
          -- one bad event must not abort the run: log it by id and go on; it stays pending for the next sweep
          raise warning 'pending-rate sweep skipped event %: % (%)', v_id, sqlerrm, sqlstate;
        end if;
      end;
    end if;
  end loop;
  return (select count(*) from public.assistance_events e where e.id = any (v_ids) and not e.flag_pending_rate)::integer;
end $$;
revoke all on function app.sweep_pending_rates(char) from public;
grant execute on function app.sweep_pending_rates(char) to app_worker;
