-- Phase 4c, Task 7: staff answer a family's reply in free text, inside 24 hours of the family's last message.
--   * outbox_messages.body: the text of a free-text row (template 'free_text'), 1 to 1000 characters; every other row has none.
--   * a free-text household row has no purpose (it is no message type, so no type switch or consent purpose applies; STOP still does).
--   * app.reply_window_last(outbox): when the family last wrote from that row's number in its country (a household-linked reply), so the
--     worker re-checks the 24-hour window at send time; app_worker cannot read inbound_messages itself (0059).
-- Recovery: forward fix only (add-only; the replaced check is a superset).

alter table outbox_messages add column body text check (body is null or char_length(body) between 1 and 1000);
alter table outbox_messages add constraint outbox_free_text_body check ((template = 'free_text') = (body is not null));

alter table outbox_messages drop constraint household_has_target;
alter table outbox_messages add constraint household_has_target check (
  recipient_kind <> 'household' or (
    (purpose is not null or template = 'free_text') and country_id is not null and language is not null
    and (
      (status = 'suppressed' and contact_kind is null and phone_number_id is null and email is null)
      or (contact_kind = 'phone' and phone_number_id is not null and email is null and channel in ('whatsapp', 'sms'))
      or (contact_kind = 'email' and email is not null and phone_number_id is null and channel = 'email')
    )
  )
);

create function app.reply_window_last(p_outbox uuid) returns timestamptz
language sql stable security definer
set search_path = pg_catalog
as $$
  select max(m.received_at)
  from public.outbox_messages o
  join public.phone_numbers pn on pn.id = o.phone_number_id
  join public.inbound_messages m on m.from_e164 = pn.e164 and m.country_id = o.country_id and m.household_id is not null
  where o.id = p_outbox
$$;
revoke all on function app.reply_window_last(uuid) from public;
grant execute on function app.reply_window_last(uuid) to app_worker;
