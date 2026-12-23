-- The receipt of a field log is part of the immutable event, so a lost
-- response is replayable even after the normal HTTP idempotency window.
alter table assistance_events
  add column field_device_id uuid references devices(id),
  add column field_digest text,
  -- the phone's own clock when the aid was logged (the same evidence as collection_events.device_time)
  add column field_device_time timestamptz,
  -- why the event was saved with needs_review: the codes of the checks that failed (spec section 5)
  add column review_reasons text[] not null default '{}',
  add constraint field_log_origin check (
    num_nonnulls(field_device_id, field_digest) in (0,2)
    and (field_device_time is null or field_device_id is not null)
  );

-- Zakat needs an eligibility, or waits in Needs review for one. The unnamed check of 0030 also bound a reversed event and
-- its reversal row, so an event saved without an eligibility could be neither reversed nor cleared. Those two rows are
-- history, not aid; for every other row the meaning is the old one.
do $$
declare
  v_name text;
begin
  select c.conname into strict v_name from pg_constraint c
   where c.conrelid = 'public.assistance_events'::regclass and c.contype = 'c'
     and pg_get_constraintdef(c.oid) like '%eligibility_id IS NOT NULL%flag_needs_review%';
  execute format('alter table public.assistance_events drop constraint %I', v_name);
end $$;
alter table assistance_events add constraint assistance_events_zakat_eligibility check (
  fund <> 'zakat' or eligibility_id is not null or flag_needs_review
  or status = 'reversed' or reverses_event_id is not null
);
