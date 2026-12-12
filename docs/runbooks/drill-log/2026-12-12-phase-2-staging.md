# 2026-12-12: Phase 2 deployed to staging

**Operator:** the project owner, with Claude Code (AWS profile `bms-staging`, role BmsAdmin).

## Deploy
1. **Started staging** with `infra/scripts/staging-start.sh`: RDS, then EC2, then an API health check.
2. **Deployed three CDK stacks,** one at a time:
   - command: `npx cdk deploy -e <stack> -c env=staging -c originProtocol=http -c account=479323463192`;
   - the diff was reviewed first and showed only the expected changes:
     - **data:** adds SSM `/bms/id-number-key-id` and `/bms/files-bucket`, and CORS on the existing files bucket (PUT/GET from `https://*.cloudfront.net`);
     - **compute:** exports the host role (no resource changes, so the instance was not replaced);
     - **identity:** adds the `HostUserAdmin` policy, which allows `cognito-idp:AdminCreateUser`, `AdminGetUser` and `AdminDeleteUser` on the pool;
   - edge was not deployed: its only diff is the per-synth `OriginSecretSync` token.
   - No new billable resources.
3. **Deploy workflow** (run 48971504112, workflow_dispatch, staging, sha 1b721f4): plan, images, migrations, release and web all succeeded. The API is healthy.
4. **Rendered env:**
   - `api.env` has `ID_NUMBER_KEY_ID`, `FILES_BUCKET` and `APP_BASE_URL`;
   - `worker.env` has `APP_BASE_URL`, which is all the worker needs, since import IDs are sealed in the API.
5. **First System Admin** created with `create-first-admin.ts`:
   - It ran over the SSM port-forward, using the in-process name resolution in `first-admin.md` (there was no admin right to the hosts file), with full TLS verification against the RDS name.
   - The Cognito user was created in `FORCE_CHANGE_PASSWORD`, with `system_admin` granted in all 3 countries.
   - The temporary password was written only to a private file for the owner.

## Performance (5,000 synthetic persons in GZ)

**Method:**
- 1,200 households, 5,000 persons and 1,079 phones were seeded as `bms_api`.
- The 15 list and search queries from `households.service.ts` were timed 60 times each, with one `EXPLAIN (ANALYZE, BUFFERS)` per query.
- Everything ran in one transaction that was rolled back afterwards, because `bms_api` has no DELETE on these tables. **Nothing remains**: the households, persons and audit counts are back to their earlier values. The only trace is that the audit id sequence moved forward by about 8,358.
- The client timings include about 135 ms of tunnel round trip, measured with `select 1`.

**Results:**
- **Search: passes.** All 8 queries have p95 at or under 383 ms client-side, and 40–212 ms on the server.
- **List without a search term: fails.**
  - p95 is 929–1,444 ms client-side, and 634–1,115 ms on the server.
  - Only `source=import` passes (p95 404 ms).
  - Causes:
    - The new tables had **no statistics** (`bms_api` can't ANALYZE), so the planner estimated 1 row and scanned persons once per household.
    - The list query builds a head and sort name for every household in the country before applying the keyset page.
- **Arabic-only name search returned 0 rows** for names that exist. The trigram comparison runs against the combined Arabic and English string, so an Arabic-only query never reaches the threshold. This is a correctness bug against Review Focus 1.

Details: `.superpowers/sdd/2026-12-11-bms-phase-2-families/task-19-perf-report.md`, a local workspace file that is not in git.

## Follow-up (in progress)
- Fix Arabic name search.
- Make the list page index-driven, with the keyset applied before the head and sort-name work.
- Run ANALYZE after an import commits.
- Re-measure on staging after the fixes are deployed.

## Smoke test
Pending. It needs the System Admin's first sign-in (TOTP enrolment).
