-- Phase 4b, Task 7: what the sending engine needs beyond 0051/0052/0055.
--   * outbox_messages.suppress_reason: why a message was not sent (hold_reason stays "why it waits").
--   * a suppressed household row may have no contact point (nobody to send to is itself a reason worth recording).
--   * messaging_budget_months.warned_at: the "80% used" warning is written once per month; the worker may set it (it still may not change limits).
--   * review_items kind 'message_problem': "Needs review" item for a message that cannot go out (template not approved).
--   * two definer functions, because app_worker has no read on phone_numbers, persons or households (by design, 0016):
--     app.outbox_delivery gives the worker the address and the name-free variables of ONE outbox row,
--     app.open_message_review_item opens the review item for that row's household.
-- Recovery: forward fix only (add-only; the two replaced checks are supersets).

alter table outbox_messages add column suppress_reason text;
grant update (suppress_reason) on outbox_messages to app_worker;

-- Superset of household_has_target: a suppressed row may carry no contact point at all.
alter table outbox_messages drop constraint household_has_target;
alter table outbox_messages add constraint household_has_target check (
  recipient_kind <> 'household' or (
    purpose is not null and country_id is not null and language is not null
    and (
      (status = 'suppressed' and contact_kind is null and phone_number_id is null and email is null)
      or (contact_kind = 'phone' and phone_number_id is not null and email is null and channel in ('whatsapp', 'sms'))
      or (contact_kind = 'email' and email is not null and phone_number_id is null and channel = 'email')
    )
  )
);

alter table messaging_budget_months add column warned_at timestamptz;
grant update (warned_at) on messaging_budget_months to app_worker;

alter table review_items drop constraint review_items_kind_check;
alter table review_items add constraint review_items_kind_check
  check (kind in ('application', 'safeguarding_visit', 'missing_documents', 'zakat_review', 'message_problem'));

-- The address (E.164 number or email) and the first name and reference code of one outbox row. Nothing else leaves the database.
create function app.outbox_delivery(p_outbox uuid) returns table (address text, first_name text, ref_code text)
language sql stable security definer
set search_path = pg_catalog
as $$
  select coalesce(pn.e164, o.email::text),
         nullif(split_part(btrim(case when o.language = 'ar' then coalesce(p.name_ar, p.name_en) else coalesce(p.name_en, p.name_ar) end), ' ', 1), ''),
         h.ref_code
  from public.outbox_messages o
  left join public.phone_numbers pn on pn.id = o.phone_number_id
  left join public.persons p on p.id = o.person_id
  left join public.households h on h.id = o.household_id
  where o.id = p_outbox
$$;
revoke all on function app.outbox_delivery(uuid) from public;
grant execute on function app.outbox_delivery(uuid) to app_worker;

-- One open "message problem" item per household (the review_items unique index); a second one for the same household is absorbed.
create function app.open_message_review_item(p_outbox uuid) returns uuid
language sql security definer
set search_path = pg_catalog
as $$
  insert into public.review_items (country_id, kind, household_id, person_id)
  select o.country_id, 'message_problem', o.household_id, o.person_id
  from public.outbox_messages o
  where o.id = p_outbox and o.household_id is not null and o.country_id is not null
  on conflict do nothing
  returning id
$$;
revoke all on function app.open_message_review_item(uuid) from public;
grant execute on function app.open_message_review_item(uuid) to app_worker;
