-- Phase 4b, Task 14: invitations end to end.
--   * outbox_messages (invitation_id, country_id) points at invitations (id, country_id) (carried from Task 1's review).
--   * an invitation starts `queued` (a message waits in the outbox, possibly held by a pause) and follows its message: sent, delivered, failed.
--   * three definer functions for the anonymous page: open a link, attach its draft, record progress. app_public still has no table privilege.
-- Recovery: forward fix only. To undo, drop the trigger, the three functions, the index and the constraint, and restore the old status check.

alter table outbox_messages
  add constraint outbox_invitation_fk foreign key (invitation_id, country_id) references invitations (id, country_id);

alter table invitations drop constraint invitations_status_check;
alter table invitations add constraint invitations_status_check
  check (status in ('queued', 'sent', 'delivered', 'failed', 'opened', 'started', 'submitted', 'expired', 'cancelled'));
alter table invitations alter column status set default 'queued';

create index invitations_draft on invitations (draft_id) where draft_id is not null;

-- ---- an invitation follows its message. Only forward moves of the first three states (a family who opened the link is never moved back).
-- A harmless skip (the invitation was closed, a duplicate) says nothing about delivery.
create function app.invitation_follow_outbox() returns trigger
language plpgsql security definer
set search_path = pg_catalog
as $$
declare
  v text;
begin
  v := case
    when new.status in ('delivered', 'read') then 'delivered'
    when new.status in ('accepted', 'sending', 'sent') then 'sent'
    when new.status in ('failed', 'undelivered') then 'failed'
    when new.status = 'suppressed' and coalesce(new.suppress_reason, '') not in ('invitation_closed', 'duplicate_recent') then 'failed'
    else null end;
  if v is null then
    return new;
  end if;
  update public.invitations set status = v
  where id = new.invitation_id
    and ((v = 'sent' and status = 'queued')
      or (v = 'delivered' and status in ('queued', 'sent', 'failed'))
      or (v = 'failed' and status in ('queued', 'sent')));
  return new;
end $$;
revoke all on function app.invitation_follow_outbox() from public;
create trigger outbox_follow_invitation after insert or update of status on outbox_messages
  for each row when (new.invitation_id is not null) execute function app.invitation_follow_outbox();

-- ---- open a link (the family's page). The token hash is the only key.
-- state: unknown (no such link, or one staff cancelled: indistinguishable), replaced, expired, submitted, ok.
-- ok only reports what the link is; the visit is recorded by app.public_invitation_visit once the page has passed its own checks
-- (token rate limit, applications open). Nothing is revealed for the other states.
create function app.public_invitation_open(p_hash bytea) returns jsonb
language plpgsql security definer
set search_path = pg_catalog
as $$
declare
  i record;
begin
  select x.id, x.country_id, x.name, x.email::text as email, x.language, x.status, x.expires_at, x.replaced_by, x.draft_id, x.last_step,
         n.e164, c.code as country_code
  into i
  from public.invitations x
  join public.countries c on c.id = x.country_id
  left join public.phone_numbers n on n.id = x.phone_number_id
  where x.token_hash = p_hash;
  if not found then
    return jsonb_build_object('state', 'unknown');
  end if;
  if i.status = 'cancelled' then
    return jsonb_build_object('state', case when i.replaced_by is not null then 'replaced' else 'unknown' end);
  end if;
  if i.status = 'submitted' then
    return jsonb_build_object('state', 'submitted');
  end if;
  if i.status = 'expired' or i.expires_at <= now() then
    return jsonb_build_object('state', 'expired');
  end if;
  return jsonb_build_object('state', 'ok', 'countryId', i.country_id, 'countryCode', i.country_code, 'name', i.name, 'phone', i.e164,
                            'email', i.email, 'language', i.language, 'draftId', i.draft_id, 'lastStep', i.last_step);
end $$;
revoke all on function app.public_invitation_open(bytea) from public;
grant execute on function app.public_invitation_open(bytea) to app_public;

-- ---- the draft behind a link: set only if it is still what the caller saw (p_old), so two tabs opening at once end with one draft.
-- Returns the draft the link points at afterwards.
create function app.public_invitation_attach_draft(p_hash bytea, p_new uuid, p_old uuid) returns uuid
language plpgsql security definer
set search_path = pg_catalog
as $$
declare
  v_id uuid;
  v_draft uuid;
begin
  update public.invitations set draft_id = p_new
  where token_hash = p_hash and draft_id is not distinct from p_old and status not in ('cancelled', 'submitted', 'expired')
  returning id into v_id;
  if found then
    update public.public_drafts set invitation_id = v_id where id = p_new and invitation_id is null;
    return p_new;
  end if;
  select draft_id into v_draft from public.invitations where token_hash = p_hash;
  return v_draft;
end $$;
revoke all on function app.public_invitation_attach_draft(bytea, uuid, uuid) from public;
grant execute on function app.public_invitation_attach_draft(bytea, uuid, uuid) to app_public;

-- ---- a saved draft moves its invitation to `started` and records the step. A draft that belongs to no invitation matches nothing.
create function app.public_invitation_progress(p_draft uuid, p_step integer) returns void
language sql security definer
set search_path = pg_catalog
as $$
  update public.invitations
  set status = 'started', last_step = p_step
  where draft_id = p_draft
    and status in ('queued', 'sent', 'delivered', 'failed', 'opened', 'started')
    and (status <> 'started' or last_step is distinct from p_step)
$$;
revoke all on function app.public_invitation_progress(uuid, integer) from public;
grant execute on function app.public_invitation_progress(uuid, integer) to app_public;

-- ---- the visit: counted once the open request is going to be served (not rate-limited, applications open).
create function app.public_invitation_visit(p_hash bytea) returns void
language sql security definer
set search_path = pg_catalog
as $$
  update public.invitations
  set opened_count = opened_count + 1,
      status = case when status in ('queued', 'sent', 'delivered', 'failed') then 'opened' else status end
  where token_hash = p_hash and status not in ('cancelled', 'submitted', 'expired') and expires_at > now()
$$;
revoke all on function app.public_invitation_visit(bytea) from public;
grant execute on function app.public_invitation_visit(bytea) to app_public;
