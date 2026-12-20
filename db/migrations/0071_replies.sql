-- Phase 4c, Task 6: a family's reply is linked to its household (plan call 7), shows on the household thread and opens a "New reply" item.
--   * inbound_messages.household_id / person_id: set when the number belongs to living members of exactly one household in the row's
--     country. The person is that member when only one has the number, otherwise the household's living head. A number in two or more
--     households of the country is not linked (both stay null; the row is still kept for the Messages page).
--   * review_items kind 'reply': one open item per household (the review_items_open_household unique index); a second reply is absorbed.
--   * app.store_inbound_message: a new version that links and opens the item. STOP and START never reach it, so they open nothing.
-- Recovery: forward fix only (add-only). Existing rows keep null links.

alter table inbound_messages add column household_id uuid;
alter table inbound_messages add column person_id uuid;
alter table inbound_messages add foreign key (household_id, country_id) references households (id, country_id);
alter table inbound_messages add foreign key (person_id, country_id) references persons (id, country_id);
create index inbound_messages_household on inbound_messages (country_id, household_id, received_at desc, id desc) where household_id is not null;

alter table review_items drop constraint review_items_kind_check;
alter table review_items add constraint review_items_kind_check
  check (kind in ('application', 'safeguarding_visit', 'missing_documents', 'zakat_review', 'message_problem', 'reply'));

create or replace function app.store_inbound_message(p_sid text, p_e164 text, p_channel text, p_body text) returns int
language plpgsql security definer
set search_path = pg_catalog
as $$
declare
  v_countries uuid[];
  c uuid;
  v_hh uuid;
  v_person uuid;
  v_id bigint;
  v_n int := 0;
begin
  select coalesce(array_agg(distinct pc.country_id), '{}') into v_countries
  from public.phone_numbers pn join public.person_contacts pc on pc.phone_number_id = pn.id where pn.e164 = p_e164;
  if cardinality(v_countries) = 0 then v_countries := array[null::uuid]; end if;
  foreach c in array v_countries loop
    v_hh := null;
    v_person := null;
    if c is not null then
      -- the living members of this country who have the number, by household
      select case when count(distinct p.household_id) = 1 then min(p.household_id::text)::uuid end,
             case when count(distinct p.household_id) = 1 and count(distinct p.id) = 1 then min(p.id::text)::uuid end
        into v_hh, v_person
      from public.phone_numbers pn
      join public.person_contacts pc on pc.phone_number_id = pn.id and pc.country_id = c
      join public.persons p on p.id = pc.person_id and not p.deceased
      where pn.e164 = p_e164;
      if v_hh is not null and v_person is null then
        select p.id into v_person from public.persons p
        where p.household_id = v_hh and p.role_in_household = 'head' and not p.deceased order by p.created_at, p.id limit 1;
      end if;
    end if;
    v_id := null;
    insert into public.inbound_messages (sid, country_id, channel, from_e164, body, household_id, person_id)
    values (p_sid, c, p_channel, p_e164, left(p_body, 1000), v_hh, v_person)
    on conflict do nothing
    returning id into v_id;
    if v_id is not null then
      v_n := v_n + 1;
      if v_hh is not null then
        insert into public.review_items (country_id, kind, household_id, person_id) values (c, 'reply', v_hh, v_person) on conflict do nothing;
      end if;
    end if;
  end loop;
  return v_n;
end $$;
