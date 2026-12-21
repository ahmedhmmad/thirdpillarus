# Runbook: the medical facts role (one-time, before deploying Phase 5b)

## Why it exists
Tags such as Amputee, Medical Case and Cancer Patient need medical answers, which only staff with the `medical` permission may see.
The owner approved narrow database readers for them (Phase 5b, ruling C1): `app.rule_medical_facts` for staff sessions, and
`app.worker_medical_facts` for the nightly retag (execute for `app_worker` only). They return only flags (has a condition, which of
a rule's condition terms match, evacuated, evacuation date, urgency), never the free text; `rule_medical_facts` answers only
sessions that hold `medical` in that country.

So that no other database function can read medical answers, these two readers are owned by their own role, `app_medical_facts`. Only that
role has a read policy on `medical_needs`. `app_owner` gets SET (not INHERIT) on it, so migrations can hand the function to the
role, but app_owner's own functions gain nothing.

Creating a role needs the RDS master account. The automatic deploy runs migrations as `bms_migrator`, which cannot create roles.
That is why this is a manual step. Without it, migration `0081_tags_rules.sql` stops at its first statement with
"Role app_medical_facts is missing..." and changes nothing; the deploy fails cleanly.

## When
Once per environment (staging, then prod), as the master, **before** the deploy that contains Phase 5b. Prod needs the owner's
approval as for any prod change (see the release plan).

## Command
Use the same TLS settings and SSM port-forward as `docs/runbooks/first-deploy.md` (the master secret is `bms_master`):

```sh
export PGSSLMODE=verify-full PGSSLROOTCERT=infra/certs/rds-global-bundle.pem
MASTER_URL="host=<rds endpoint> hostaddr=127.0.0.1 port=<local port> dbname=bms user=bms_master"
psql "$MASTER_URL" -v ON_ERROR_STOP=1 -f infra/scripts/medical-facts-role.sql
```

`infra/scripts/db-bootstrap.sql` includes the same file, so a full bootstrap run (with its password variables) also works.
A new environment does not get it automatically: its first migrate (first-deploy.md step 4) runs before the bootstrap and stops
at 0081. Run this file as the master then and migrate again, as first-deploy.md step 4 describes. The bootstrap (step 5) re-runs
it harmlessly.

## Verify
```sql
select rolname, rolcanlogin, rolbypassrls from pg_roles where rolname = 'app_medical_facts';
-- expect: app_medical_facts | f | f
select m.roleid::regrole, m.member::regrole, m.inherit_option, m.set_option
  from pg_auth_members m where m.roleid = 'app_medical_facts'::regrole;
-- expect: app_medical_facts | app_owner | f | t
```
After the deploy:
```sql
select p.proname from pg_proc p where p.proowner = 'app_medical_facts'::regrole;
-- expect exactly: rule_medical_facts, worker_medical_facts
```

## Re-running
Safe to re-run: the role is created only if missing, and the attribute and grant statements are idempotent.

## Rollback
Not needed for a failed deploy (0081 changes nothing without the role). To remove after a rollback of 5b: drop the function and its
two policies in a migration, then, as the master, `drop role app_medical_facts;`.
