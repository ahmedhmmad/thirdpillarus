-- The seven family emails (owner's document of 2026-12-30; docs/plans/2026-12-31-family-emails.md). Numbers 0120-0123 belong to open pull requests.
--   * app.family_email gives the worker what ONE email row may show, and nothing for a phone row. No ID number, zakat status, income, medical
--     answer or photo is ever in it; a medical document is never named. What the country hides on the digital ID card the approval email hides too.
--   * an invitation can now go by phone and by email: it follows both, and a held email does not count as sent.
-- Recovery: forward fix only. To undo, drop the function and the policy, and restore app.invitation_follow_outbox from 0064.

-- the names of the general documents still missing (never a medical one)
create policy owner_read_open on documents for select to app_owner using (area = 'general' and status in ('missing', 'requested'));

create function app.family_email(p_outbox uuid, p_now timestamptz) returns jsonb
language plpgsql stable security definer
set search_path = pg_catalog
as $$
declare
  o record;
  c record;
  i record;
  p record;
  h record;
  d record;
  v_disp jsonb;
  v_next jsonb;
  v_out jsonb;
begin
  select x.purpose, x.country_id, x.household_id, x.person_id, x.invitation_id, x.vars into o
  from public.outbox_messages x where x.id = p_outbox and x.channel = 'email' and x.recipient_kind = 'household';
  if not found then return null; end if;
  select k.name_ar, k.name_en, k.time_zone, k.settings into c from public.countries k where k.id = o.country_id;

  if o.purpose = 'invitation' then
    select n.name, n.expires_at into i from public.invitations n where n.id = o.invitation_id and n.country_id = o.country_id;
    if not found then return null; end if;
    return jsonb_build_object('invitation', jsonb_build_object('name', i.name, 'expires', to_char(i.expires_at at time zone c.time_zone, 'YYYY-MM-DD'),
      'country', jsonb_build_object('ar', c.name_ar, 'en', c.name_en)));
  end if;

  select q.name_ar, q.name_en into p from public.persons q where q.id = o.person_id and q.country_id = o.country_id;
  select q.id, q.ref_code into h from public.households q where q.id = o.household_id and q.country_id = o.country_id;
  if p is null or h.id is null then return null; end if;
  v_out := jsonb_build_object('name', jsonb_build_object('ar', p.name_ar, 'en', p.name_en), 'householdId', h.id);

  if o.purpose = 'approval_digital_id' then
    v_disp := coalesce(c.settings -> 'idDisplay', '{}'::jsonb);
    v_out := v_out || jsonb_build_object('familyId', h.ref_code);
    if coalesce((v_disp ->> 'programs')::boolean, true) then
      v_out := v_out || jsonb_build_object('programs', coalesce((
        select jsonb_agg(jsonb_build_object('ar', g.name_ar, 'en', g.name_en) order by g.name_en)
        from (select distinct r.name_ar, r.name_en from public.enrollments e join public.programs r on r.id = e.program_id
              where e.household_id = h.id and e.country_id = o.country_id and e.status = 'active') g), '[]'::jsonb));
    end if;
    if coalesce((v_disp ->> 'coveredMembers')::boolean, true) then
      v_out := v_out || jsonb_build_object('covers', coalesce((
        select jsonb_agg(jsonb_build_object('ar', q.name_ar, 'en', q.name_en) order by q.created_at, q.id)
        from public.persons q where q.household_id = h.id and q.country_id = o.country_id and not q.deceased and q.id <> o.person_id), '[]'::jsonb));
    end if;
    -- the same distribution, by the same rules, as the digital ID page shows first
    v_next := app.public_next_distributions(h.id, p_now) -> 0;
    if v_next is not null then
      v_out := v_out || jsonb_build_object('distribution', jsonb_strip_nulls(jsonb_build_object(
        'name', jsonb_build_object('ar', v_next ->> 'name', 'en', v_next ->> 'name'), 'date', v_next ->> 'date', 'start', v_next ->> 'start', 'end', v_next ->> 'end',
        'place', v_next #>> '{location,name}', 'address', v_next #>> '{location,address}',
        'mapUrl', (select l.map_url from public.locations l where l.country_id = o.country_id and l.name = v_next #>> '{location,name}'
                     and l.address = v_next #>> '{location,address}' order by l.active desc, l.created_at desc limit 1))));
    end if;
  elsif o.purpose = 'waiting_list' then
    v_out := v_out || jsonb_build_object('programs', coalesce((
      select jsonb_agg(jsonb_build_object('ar', g.name_ar, 'en', g.name_en) order by g.name_en)
      from (select distinct r.name_ar, r.name_en from public.enrollments e join public.programs r on r.id = e.program_id
            where e.household_id = h.id and e.country_id = o.country_id and e.status = 'waiting_list') g), '[]'::jsonb));
  elsif o.purpose = 'additional_document' then
    v_out := v_out || jsonb_build_object('documents', coalesce((
      select jsonb_agg(jsonb_build_object('ar', t.name_ar, 'en', t.name_en) order by x.created_at, x.id)
      from public.documents x join public.document_types t on t.id = x.document_type_id
      where x.household_id = h.id and x.country_id = o.country_id and x.area = 'general' and x.status in ('missing', 'requested')), '[]'::jsonb));
  elsif o.purpose = 'distribution_reminder' then
    select g.name_ar, g.name_en, z.date, z.start_time, z.end_time, l.name, l.address, l.map_url into d
    from public.distributions z join public.programs g on g.id = z.program_id join public.locations l on l.id = z.location_id
    where z.id = (o.vars ->> 'distributionId')::uuid and z.country_id = o.country_id;
    if not found then return null; end if;
    v_out := v_out || jsonb_build_object('distribution', jsonb_strip_nulls(jsonb_build_object(
      'name', jsonb_build_object('ar', d.name_ar, 'en', d.name_en), 'date', to_char(d.date, 'YYYY-MM-DD'),
      'start', to_char(d.start_time, 'HH24:MI'), 'end', to_char(d.end_time, 'HH24:MI'), 'place', d.name, 'address', d.address, 'mapUrl', d.map_url)));
  end if;
  return v_out;
end $$;
revoke all on function app.family_email(uuid, timestamptz) from public;
grant execute on function app.family_email(uuid, timestamptz) to app_worker;

-- As 0064, for an invitation with a phone message and an email: `sending` is not sent yet (a held email goes back to the queue), an email that
-- went lifts the `failed` a phone message left, and one of the two failing says nothing while the other is on its way or arrived.
create or replace function app.invitation_follow_outbox() returns trigger
language plpgsql security definer
set search_path = pg_catalog
as $$
declare
  v text;
begin
  v := case
    when new.status in ('delivered', 'read') then 'delivered'
    when new.status in ('accepted', 'sent') then 'sent'
    when new.status in ('failed', 'undelivered') then 'failed'
    when new.status = 'suppressed' and coalesce(new.suppress_reason, '') not in ('invitation_closed', 'duplicate_recent') then 'failed'
    else null end;
  if v is null then
    return new;
  end if;
  if v = 'failed' and exists (
    select 1 from public.outbox_messages x
    where x.invitation_id = new.invitation_id and x.id <> new.id and (x.channel = 'email') <> (new.channel = 'email')
      and x.status in ('queued', 'processing', 'sending', 'accepted', 'sent', 'delivered', 'read')) then
    return new;
  end if;
  update public.invitations set status = v
  where id = new.invitation_id
    and ((v = 'sent' and (status = 'queued' or (status = 'failed' and new.channel = 'email')))
      or (v = 'delivered' and status in ('queued', 'sent', 'failed'))
      or (v = 'failed' and status in ('queued', 'sent')));
  return new;
end $$;
