-- Phase 4b (controller ruling R13): the outbox never stores a plaintext token or link.
-- A family message that carries a link names it by reference (`vars.linkRef = '<kind>:<token row id>'`, kind digital | invitation);
-- the worker resolves it when it sends: it reads the token row's sealed copy through app.outbox_link, unseals it with the ID-number
-- key (context `token:<kind>:<id>`), builds the URL, hands it to Twilio and never writes it back.
-- `link` is no longer an allowed stored variable. Recovery: forward fix only (restore the old allowlist and drop the function).

-- Any plaintext link a pre-release row still holds is removed (those rows are not sent with a link; staff resend them).
update outbox_messages set vars = vars - 'link' where vars ? 'link';

alter table outbox_messages drop constraint household_vars_allowlist;
alter table outbox_messages add constraint household_vars_allowlist check (
  recipient_kind <> 'household'
  or (jsonb_typeof(vars) = 'object' and (vars - array['firstName', 'refCode', 'linkRef', 'orgShortName']) = '{}'::jsonb
      and (not (vars ? 'linkRef') or vars ->> 'linkRef' ~ '^(digital|invitation):[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'))
);

-- The sealed token a message refers to, and whether its link still works (a revoked digital ID, a cancelled / replaced / expired /
-- finished invitation is not live). No row: the reference points at nothing.
create function app.outbox_link(p_outbox uuid) returns table (kind text, token_id uuid, ciphertext bytea, live boolean)
language sql stable security definer
set search_path = pg_catalog
as $$
  with ref as (
    select split_part(o.vars ->> 'linkRef', ':', 1) as kind, split_part(o.vars ->> 'linkRef', ':', 2)::uuid as id
    from public.outbox_messages o where o.id = p_outbox and o.vars ? 'linkRef'
  )
  select r.kind, i.id, i.token_ciphertext,
         (i.status in ('queued', 'sent', 'delivered', 'failed', 'opened', 'started') and i.expires_at > now())
  from ref r join public.invitations i on r.kind = 'invitation' and i.id = r.id
  union all
  select r.kind, d.id, d.token_ciphertext, (d.revoked_at is null)
  from ref r join public.digital_ids d on r.kind = 'digital' and d.id = r.id and d.kind = 'digital'
$$;
revoke all on function app.outbox_link(uuid) from public;
grant execute on function app.outbox_link(uuid) to app_worker;
