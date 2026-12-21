-- The role that owns app.rule_medical_facts and app.worker_medical_facts, the only approved definer reads of medical_needs
-- (Phase 5b, ruling C1).
-- Only a role-creating account (the RDS master) can run this; migrations cannot. Included by db-bootstrap.sql and run by
-- the test database setup (plain SQL, no psql commands). Safe to re-run. See docs/runbooks/medical-facts-role.md.
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'app_medical_facts') then
    create role app_medical_facts nologin nobypassrls;
  end if;
end $$;
alter role app_medical_facts nobypassrls;
-- SET only, no INHERIT: app_owner may create the function and hand it to this role (alter ... owner to), but app_owner's own
-- definer functions never gain this role's read of medical_needs.
grant app_medical_facts to app_owner with inherit false, set true;
