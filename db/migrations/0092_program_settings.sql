-- Programs and program settings (plan 2026-12-22, Task 1). What a program is (category, label colour, who the aid is given to, the usual
-- kind of aid) is shared by every country; how it runs (frequency, amount, places, months) is per country, on program_countries.
-- The lists copy PROGRAM_CATEGORIES, LABEL_COLOURS, RECIPIENT_UNITS, AID_KINDS and PROGRAM_FREQUENCIES in packages/shared/src/schemas.
-- Recovery: add-only. To undo: drop the added columns, the two triggers and their functions.

alter table programs
  add column category text check (category in ('cash', 'sponsorship', 'housing', 'medical', 'food', 'education', 'events')),
  add column label_colour text not null default 'slate' check (label_colour in ('plum', 'teal', 'blue', 'rose', 'green', 'navy', 'amber', 'slate')),
  add column aid_unit text not null default 'household' check (aid_unit in ('household', 'person')),
  add column aid_kind text not null default 'cash' check (aid_kind in ('cash', 'food_parcel', 'clothing_voucher', 'hygiene_kit', 'blankets', 'other_aid'));

-- Every program starts with its own colour, and the ones that already choose children give aid to each child.
update programs p
   set label_colour = (array['plum', 'teal', 'blue', 'rose', 'green', 'navy', 'amber', 'slate'])[1 + (x.n - 1) % 8],
       aid_unit = case when p.choose_children then 'person' else 'household' end
  from (select id, row_number() over (order by created_at, id) as n from programs) x
 where x.id = p.id;

alter table program_countries
  add column frequency text check (frequency in ('one_time', 'monthly', 'quarterly', 'every_six_months', 'yearly')),
  -- a suggestion that fills in the distribution form, never a limit; empty: set per distribution
  add column amount_minor bigint check (amount_minor > 0),
  add column currency char(3) references currencies (code),
  -- places; empty: variable. A full program warns, it never blocks.
  add column slots integer check (slots >= 1),
  -- the months it runs (start above end wraps over the new year); both empty: all year
  add column start_month smallint check (start_month between 1 and 12),
  add column end_month smallint check (end_month between 1 and 12),
  add constraint program_countries_amount check ((amount_minor is null) = (currency is null)),
  add constraint program_countries_months check ((start_month is null) = (end_month is null));

-- FORCE RLS binds the owner too, and there is no owner policy for writing here: allow this one update only.
create policy tmp_0092 on program_countries for update to app_owner using (true) with check (true);
update program_countries pc set frequency = case when p.one_off then 'one_time' else 'monthly' end from programs p where p.id = pc.program_id;
drop policy tmp_0092 on program_countries;

-- programs.one_off stays: Log assistance and the enrollment check read it. A country added without a frequency takes it from there.
create function app.program_country_frequency() returns trigger
language plpgsql
set search_path = pg_catalog
as $$
begin
  if new.frequency is null then
    select case when p.one_off then 'one_time' else 'monthly' end into new.frequency from public.programs p where p.id = new.program_id;
  end if;
  return new;
end $$;
revoke all on function app.program_country_frequency() from public;
create trigger program_countries_frequency before insert on program_countries
  for each row execute function app.program_country_frequency();
alter table program_countries alter column frequency set not null;

-- One frequency saved keeps one_off in step: one-time only while every country is one-time. (A mixed program asks for an enrollment
-- everywhere, the stricter check.) A definer, because row security would hide the countries the saver cannot open.
create function app.program_one_off_sync() returns trigger
language plpgsql security definer
set search_path = pg_catalog
as $$
begin
  update public.programs p set one_off = x.one
    from (select bool_and(pc.frequency = 'one_time') as one from public.program_countries pc where pc.program_id = new.program_id) x
   where p.id = new.program_id and p.one_off is distinct from x.one;
  return null;
end $$;
revoke all on function app.program_one_off_sync() from public;
create trigger program_countries_one_off after update of frequency on program_countries
  for each row execute function app.program_one_off_sync();

select app.attach_audit('program_countries');
