-- The registration form's field list (owner, 2026-12-30). Most answers live in columns that exist (households.address and housing,
-- persons.details, person_relations.details, medical_needs); these are the ones that needed a change. All of them are already hidden in the
-- audit log or say nothing personal, and an erased family's rows here are deleted as before (0118).

-- "Divorced" is a status a father or mother can have.
alter table person_relations drop constraint person_relations_status_check;
alter table person_relations add constraint person_relations_status_check
  check (status in ('deceased', 'missing', 'detention', 'separated_here', 'separated_elsewhere', 'divorced', 'unable', 'remarried', 'abandoned', 'unknown', 'other'));

-- Aid from other charities: how often it comes, and to whom (null: the whole family).
alter table outside_aid_entries
  add column frequency text check (frequency in ('monthly', 'one_time', 'occasionally')),
  add column given_to_person_id uuid,
  add constraint outside_aid_given_to foreign key (given_to_person_id, country_id) references persons (id, country_id);
create index outside_aid_given_to on outside_aid_entries (given_to_person_id) where given_to_person_id is not null;

-- The approval email goes to the address given on the application, whatever was chosen about messages. app_worker has no read on persons (by
-- design, 0016 and 0058), so it asks about ONE outbox row and gets yes or no; nothing about the person leaves the database.
create function app.outbox_email_given(p_outbox uuid) returns boolean
language sql stable security definer
set search_path = pg_catalog
as $$
  select exists (
    select 1 from public.outbox_messages o
    join public.persons p on p.id = o.person_id
    where o.id = p_outbox and o.purpose = 'approval_digital_id' and o.channel = 'email'
      and lower(btrim(p.details ->> 'email')) = lower(btrim(o.email::text)))
$$;
revoke all on function app.outbox_email_given(uuid) from public;
grant execute on function app.outbox_email_given(uuid) to app_worker;
