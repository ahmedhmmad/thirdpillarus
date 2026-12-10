-- Roles are cluster-wide: every statement is safe to re-run.
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'app_owner') then
    create role app_owner nologin nobypassrls;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'app_migrator') then
    create role app_migrator nologin nobypassrls;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'app_api') then
    create role app_api nologin nobypassrls;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'app_worker') then
    create role app_worker nologin nobypassrls;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'app_hooks') then
    create role app_hooks nologin nobypassrls;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'app_public') then
    create role app_public nologin nobypassrls;
  end if;
end $$;

-- Re-assert the invariant even if a role pre-existed.
alter role app_owner nobypassrls;
alter role app_migrator nobypassrls;
alter role app_api nobypassrls;
alter role app_worker nobypassrls;
alter role app_hooks nobypassrls;
alter role app_public nobypassrls;

-- The migrator runs DDL as app_owner so app_owner owns every object.
grant app_owner to app_migrator;

create extension if not exists citext;

grant create, usage on schema public to app_owner;
grant usage on schema public to app_api, app_worker, app_hooks, app_public, app_migrator;

-- app_owner creates the `app` schema (helper functions) in later migrations.
do $$ begin
  execute format('grant create on database %I to app_owner', current_database());
end $$;
