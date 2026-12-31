# Restore drill: point-in-time restore into a new instance

Goal: prove we can bring the service back from backups. **Target: under 1 hour** from "start" to "smoke test passed". Run on **staging** (never overwrite prod). Record the times in the table at the end and commit the filled-in copy to `docs/runbooks/drill-log/`.
Needs: an operator role with RDS, EC2/SSM, Route 53 and SSM-parameter access in the environment's region. All commands below are run by a person; nothing here is automated.

## 0. Prepare (before starting the clock)
- Pick the restore point: `LATEST` for the drill, or a timestamp (UTC) such as 5 minutes ago.
- Note the source instance id: `SRC=bms-staging-db` (find it with `aws rds describe-db-instances`). Note the host instance id and the current `/bms/db/host` value.
- Start the clock. T0 = ______

## 1. Restore the database (point-in-time) into a NEW instance
```sh
aws rds restore-db-instance-to-point-in-time \
  --source-db-instance-identifier "$SRC" --target-db-instance-identifier bms-staging-restore \
  --use-latest-restorable-time \
  --db-subnet-group-name <same subnet group as source> --vpc-security-group-ids <same db SG> \
  --no-publicly-accessible --deletion-protection
aws rds wait db-instance-available --db-instance-identifier bms-staging-restore
```
To restore to a specific moment, replace `--use-latest-restorable-time` with `--restore-time 2026-01-01T10:00:00Z` (UTC).
The restored instance keeps the source's master credentials and KMS key. Typical time: 15 to 30 minutes. If restoring from an AWS Backup recovery point instead (cross-region/DR vault), use `aws backup start-restore-job` and record that in the notes.
Do NOT delete or modify the source instance.

## 2. Bring up the application against it (new host, or the existing staging host)
New host (preferred; tests provisioning): deploy the compute stack with a new construct id or launch a clone from the CDK userdata, then wait for SSM to show it Online. Existing host: skip to the next bullet.
- Create SSM param `/bms/db/host` = restore endpoint (`aws rds describe-db-instances --db-instance-identifier bms-staging-restore --query 'DBInstances[0].Endpoint.Address'`). Keep the old value to repoint back.
- Passwords for `bms_*` roles are inside the restored data, so they still match SSM.
- Re-render env and recreate containers on the host (SSM Session Manager shell):
  ```sh
  cd /opt/bms && export ENV_NAME=staging && ./scripts/render-env.sh && source <(echo "export REGISTRY=<registry>/bms/staging ENV_NAME=staging TAG=$(cat current-tag)")
  LOG_GROUP=/bms/staging/containers docker compose up -d --force-recreate
  ```
- New host only: point the origin domain A record at the new Elastic IP, and make sure the origin TLS cert/key are in SSM (`render-env.sh` writes them).

## 2b. Delete again what was deleted since the restore point
The backup still holds the families whose personal data was deleted after it was taken. **Do this before any user is let back in.**
1. Download the audit day files from the restore day until today: `aws s3 cp s3://<audit bucket>/audit/ ./audit-files/ --recursive --exclude '*' --include '2027-01-1*'`. Today's entries are exported at 00:15 UTC; if the source database still answers, export them from there first (`select * from audit_log where action = 'family_erased' and at >= '<restore point>'`) and compare the ids.
2. List: `DATABASE_URL=<restored database> npx tsx scripts/replay-erasures.ts --since <restore point, UTC> --dir ./audit-files`. The output has ids only.
3. Run the same command with `--apply`. Families marked `needs_a_person` have something unsettled in the restored state (the code says what): the Country Manager settles it, then run it again.
4. The files and Twilio records of these families were already deleted; the worker's next nightly run checks them again.
5. Delete the downloaded files.

## 3. Smoke test
1. Host-local health: `docker compose exec -T api node -e "fetch('http://127.0.0.1:3000/health').then(r=>console.log(r.status))"` prints 200.
2. Through CloudFront: open the staging web app, sign in as a test admin, open a list screen; data from before the restore point is present.
3. Direct hit to the host IP on 443 from outside times out or is refused (security group allows CloudFront only).
4. Audit: confirm the newest audit row is at or just before the restore point (`select max(at) from audit_log;` via a psql session through SSM port-forward).
5. Worker: no crash-loop in `docker compose ps`; pg-boss queue tables exist.
Stop the clock. T_end = ______  Elapsed = ______ (must be < 60 min)

## 4. Clean up
- Repoint `/bms/db/host` back to the original and recreate containers, OR keep the restored instance and decommission the old one only after sign-off.
- Delete the drill instance (`aws rds modify-db-instance --no-deletion-protection`, then `delete-db-instance --skip-final-snapshot`) once recorded.
- Note: the drill itself should leave prod untouched. Staging DNS A record back to the original host if you moved it.

## Record
| Step | Start | End | Minutes | Notes |
|---|---|---|---|---|
| 1 Restore DB | | | | |
| 2 Bring up app | | | | |
| 3 Smoke test | | | | |
| Total | | | | target < 60 |
Performed by: ______  Date: ______  Restore point used: ______  Issues found / runbook fixes: ______
