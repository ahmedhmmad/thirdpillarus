-- Server-side sessions. Only the sha256 of the session token is stored, never the token.
-- Looked up by token_hash before any user context exists, so there is no RLS on this table:
-- the 256-bit token is the credential and rows are scoped by user_id (no country_id).
create table sessions (
  id uuid primary key default gen_random_uuid(),
  token_hash text not null unique,
  user_id uuid not null references users (id),
  created_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  ended_at timestamptz
);
create index sessions_user_id on sessions (user_id) where ended_at is null;
grant select, insert, update on sessions to app_api;
