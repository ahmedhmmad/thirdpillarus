-- NOT run by the EC2 host (its role cannot read the master secret). Run by the deploy pipeline / operator role that
-- is allowed to read the bms_master secret (Task 15).
-- Run ONCE per environment as the RDS master user (secret: bms_master in Secrets Manager), after the first
-- migration run has created the NOLOGIN roles app_api / app_worker / app_migrator (db/migrations/0001_roles.sql).
-- Task 15 (deploy pipeline) runs it with psql -v, passing passwords read from SSM:
--   psql "$MASTER_URL" -v ON_ERROR_STOP=1 -v api_pw="$API_PW" -v worker_pw="$WORKER_PW" \
--        -v migrator_pw="$MIGRATOR_PW" -v boss_pw="$BOSS_PW" -f infra/scripts/db-bootstrap.sql
-- TLS: always verify the server certificate against the Amazon RDS CA bundle (infra/certs/rds-global-bundle.pem):
--   export PGSSLMODE=verify-full PGSSLROOTCERT=infra/certs/rds-global-bundle.pem
-- Through an SSM port-forward, keep the RDS endpoint as the host name (verify-full checks it) and point libpq at the
-- tunnel: MASTER_URL="host=<rds endpoint> hostaddr=127.0.0.1 port=<local port> dbname=bms user=bms_master".
-- Never use sslmode=require/no-verify.
-- Idempotent: re-running resets the passwords and memberships.
\set ON_ERROR_STOP on

select format('create role %I login nobypassrls', r) from unnest(array['bms_api','bms_worker','bms_migrator','bms_boss']) r
 where not exists (select 1 from pg_roles where rolname = r) \gexec

select format('alter role bms_api password %L', :'api_pw') \gexec
select format('alter role bms_worker password %L', :'worker_pw') \gexec
select format('alter role bms_migrator password %L', :'migrator_pw') \gexec
select format('alter role bms_boss password %L', :'boss_pw') \gexec

grant app_api to bms_api;
-- Phase 4b: the API's public pool (/id, /apply) runs `set role app_public`. SET only, no INHERIT: staff requests
-- never gain app_public's privileges, and public requests run with app_public's narrow grants alone.
grant app_public to bms_api with inherit false, set true;
grant app_worker to bms_worker;
grant app_migrator to bms_migrator;

-- Phase 5b: the owner of the one approved medical reader (docs/runbooks/medical-facts-role.md).
\ir medical-facts-role.sql

-- The first migration runs as the master, so the master owns the tracking table. Every later run is bms_migrator
-- (member of app_owner via app_migrator), which must read and insert into it.
-- Only while the master still owns it: afterwards the master may no longer change the table, and a second run would stop here.
select 'alter table public.schema_migrations owner to app_owner'
 where (select tableowner from pg_tables where schemaname = 'public' and tablename = 'schema_migrations') <> 'app_owner' \gexec

-- pg-boss connection (BOSS_DATABASE_URL, Task 11): creates/migrates schema pgboss, then grants app_api enqueue rights.
-- It deliberately has no app_* membership and no access to application tables.
grant connect, create on database bms to bms_boss;

-- Bound open transactions to 10 minutes. The nightly audit export (00:15) reads by id high-water mark;
-- a transaction that allocated audit ids before the export but committed after it would be skipped.
-- Capping idle-in-transaction time keeps that window closed. Migrations (bms_migrator) are exempt.
alter role bms_api set idle_in_transaction_session_timeout = '10min';
alter role bms_worker set idle_in_transaction_session_timeout = '10min';
alter role bms_api set statement_timeout = '5min';
