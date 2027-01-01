# First deploy of an environment (operator steps, not in the pipeline)

> **Production:** follow `production-launch.md`. It has the order, the exact commands and an account of its own for production; it points
> back here for the reasons. This page describes how staging was built.

**Precondition: no AWS resource is created (no `cdk deploy`, no SSM parameter, no Organization, nothing else) until the
user confirms that the nonprofit credit is redeemed and active on account 479323463192.**

The pipeline (`.github/workflows/deploy.yml`) handles every release. These steps happen once per environment, in this order, by an operator. See also `infra/README.md`.
0. Account access, once the credit is confirmed: root creates the Organization and enables Identity Center
   (`access.md`, "Order"; `backup-account.md`, gated section steps 1-1a). All steps below run as `BmsAdmin` via
   `aws sso login`, starting with `npx cdk bootstrap aws://479323463192/us-east-1 aws://479323463192/us-west-2`.
1. `cdk deploy` the stacks (network, data, compute, edge, identity, backup, monitoring) for `-c env=staging|prod`.
   The API host role's Cognito permissions (AdminCreateUser, AdminGetUser, AdminDeleteUser, AdminSetUserMFAPreference, for invites, direct
   user creation and the two-step reset) come with the identity stack, scoped to its user pool, so no extra step is needed
   for the grant: it exists once identity is deployed. On a first deploy the usual order is enough. For a release that
   changes the identity stack together with the API or web (for example optional two-step sign-in), follow the deploy
   order in "Optional two-step sign-in (2026-12-14)" below: identity first, then API, then web.
   The host AMI is pinned in the committed `infra/cdk.context.json` (a new AMI would otherwise replace the host on any infra deploy). That is staging. Production states its image in the operator's settings file (`hostAmiId`), because this repository is public and the entry would name the account. To move to a newer AMI deliberately (OS patches, about quarterly), `npx cdk context --reset <key>` and deploy: this replaces the host, so update the `INSTANCE_ID` environment variable afterwards.
2. The `bms-<env>-deploy` stack creates the GitHub OIDC deploy role (`bms-<env>-github-deploy`) and prints the stack outputs the pipeline needs. Deploy it with `-c githubRepo=ahmedhmmad@9095455/thirdpillarus@1491001273` (the SHA-1 repo; never the archived `thirdpillarus-sha256-old`). The repo uses GitHub immutable OIDC subjects (`gh api repos/<owner>/<repo>/actions/oidc/customization/sub` shows the prefix), so trust is `repo:<owner>@<owner id>/<repo>@<repo id>:environment:<env>` and a renamed or re-created repo cannot take the role over; if staging and prod share an account, pass `-c githubOidcProviderArn=<arn>` to the second one). In GitHub Settings > Environments create `staging` and `prod`, and **require reviewers on `prod`** (it is also the only gate on the role, since the trust condition is the environment name). Set environment variables from the stack outputs: `AWS_DEPLOY_ROLE_ARN` (DeployRoleArn), `INSTANCE_ID`, `DB_INSTANCE_ID` (DbInstanceId; prod deploys snapshot this database before migrating), `WEB_BUCKET`, `DISTRIBUTION_ID`, and `VITE_COGNITO_USER_POOL_ID`, `VITE_COGNITO_CLIENT_ID`, `VITE_COGNITO_DOMAIN`, `VITE_COGNITO_REGION` (identity stack outputs). The role is scoped to this environment's ECR repos, `ssm:SendCommand` on this instance and AWS-RunShellScript, the web bucket and one distribution. Deploys run by hand only (no tag deploy). Prod can be dispatched only from `main`, and waits for the `prod` reviewer's approval.
3. `infra/scripts/seed-params.sh`, then set `/bms/db/host`, `/bms/cognito/*`, `/bms/audit-bucket` (data stack output `AuditBucketName`), `/bms/app-base-url` (`https://` + the app or CloudFront domain), `/bms/email-from`, `/bms/origin-protocol` (`https`), `/bms/origin-domain`, `/bms/origin-tls/{cert,key}`.
   `/bms/id-number-key-id` and `/bms/files-bucket` (Phase 2) are **not** set by hand: the data stack creates them from
   its ID-number KMS key and its files bucket. An environment deployed before Phase 2 gets them by redeploying
   the data stack (`cdk deploy -e bms-<env>-data`), and that redeploy must come before the app release that needs them.
4. First-ever migration must run as the RDS master (0001 creates the roles), through an SSM port-forward to RDS via the
   host (`AWS-StartPortForwardingSessionToRemoteHost`, remote host = the RDS endpoint, local port e.g. 15432). TLS is
   always fully verified against the RDS CA bundle in the repo, so the client must use the **RDS endpoint name**, not
   `localhost`: add `127.0.0.1 <rds endpoint>` to your hosts file for the session, then
   `DATABASE_URL="postgres://bms_master:<pw>@<rds endpoint>:15432/bms?sslmode=verify-full&sslrootcert=infra/certs/rds-global-bundle.pem" pnpm tsx db/run-migrate.ts`.
   **It stops at `0081_tags_rules.sql`** with "Role app_medical_facts is missing..." (0001-0080 are applied; 0081 changes nothing).
   Then, still as the master over the same tunnel, run
   `psql "host=<rds endpoint> hostaddr=127.0.0.1 port=15432 dbname=bms user=bms_master" -v ON_ERROR_STOP=1 -f infra/scripts/medical-facts-role.sql`
   (with the TLS settings of step 5) and run the same `db/run-migrate.ts` command again: it applies 0081 onward. Do this
   before step 5, while the master still owns `schema_migrations`; see docs/runbooks/medical-facts-role.md.
5. Run `db-bootstrap.sql` as the master with `psql -v` passwords from SSM (see its header), with
   `PGSSLMODE=verify-full PGSSLROOTCERT=infra/certs/rds-global-bundle.pem` and
   `host=<rds endpoint> hostaddr=127.0.0.1 port=15432` (libpq verifies the name, connects to the tunnel). Idempotent.
   Never use `sslmode=require` or `no-verify`.
   The bootstrap hands `schema_migrations` to `app_owner`; to rerun migrations as the master later (for example in disaster recovery), first `grant app_owner to bms_master` or run them as `bms_migrator`.
6. Point the origin domain A record at the host Elastic IP (`HostPublicIp` output of the compute stack).
7. Tag or dispatch a deploy. Verify the web app loads through CloudFront and that hitting the EC2 IP directly times out.
8. Create the first System Admin with `apps/api/scripts/create-first-admin.ts`, over the same SSM port-forward as
   step 4: `first-admin.md`. It refuses once an active System Admin exists; every later account is created from the
   Users screen.

### Phase 3a (money) operator notes

- **Worker job `money.pending-rate-sweep`.** The worker (not the API) schedules it daily at 02:30 UTC (pg-boss cron), and
  the API also queues a sweep per currency when Finance confirms rates. It gives a USD value to events saved as
  `pending_rate` once a confirmed rate exists. Nothing to configure: after the first deploy of this release, check the
  worker log that the schedule was created.
- **Sharia review before real money is held.** The seeded `wakalah_scope_uses` mapping (`orphan` covers sponsorship
  stipend, monthly cash, education, food parcel and winter kit; `rent` covers rent; `school` covers education; `other`
  covers other; every payment method allowed, in-kind included) and the wakalah wording text need review by the Sharia
  reviewer. The reviewer (or a System Admin) approves the text in Zakat settings, Wakalah wording, with the reference; until
  then v0.1 stays in use and is shown as not yet approved. Changing the mapping is a data migration, not a code change. Hold off on receipts and held spends in
  production until the review is done.
- **Mark one-off programs.** Existing and new programs are monthly by default. A user with the `programs` permission
  (System Admin) opens Programs and ticks the one-off checkbox on each program that is a one-off (the same call is
  `PATCH /api/programs/:id` with `{"oneOff": true}`). Only one-off programs appear in the One-off mode of Log assistance,
  and they skip the enrollment check.

### Phase 3b (distributions) operator notes

- **Country locations.** A Country Manager (permission `locations`; Case Workers with `distributions` can read them) saves each country's distribution locations from
  the Locations screen before anyone can create a distribution: a name, an address and a Google Maps link (`https` on
  `google.com/maps`, `maps.google.*`, `maps.app.goo.gl` or `goo.gl/maps`; the API enforces it). There is no delete:
  deactivate a location to hide it from new distributions; old ones keep it.
- **Partner permission.** The new permission `partners` is granted to System Admin and Country Manager (not locked).
  Partners are organization-wide rows, readable from every country by holders of `partners` or `distributions`. Link
  partners to a program (System Admin, "Funded by" on the program) before a distribution of that program can name them
  as funders.
- **Document types.** Migration 0041 seeds the document type "Signed Sheet" (name only, area `distribution`; the code uses it as the signed-sheet type);
  partner files use the existing "MOU" and "Partner Legal Document" types (seeded in 0021). They use the
  Phase 2 presigned upload; nothing to configure, but after the first deploy check both appear on the Document types
  screen. Several signed sheets can be attached to one distribution; Remove keeps the file and the audit trail.
- **Double-collection outcomes.** A second collection (a Country Manager's override) lands in Needs review. A different
  Country Manager picks **Keep as recorded** (clears the flag), **Move to sadaqah** (a 3a reversal plus one new sadaqah
  event; the reversal is approved by the decider) or **Reverse** (aid recovered, not counted), with a separate reason
  (staff error, fraud, other). Fraud also flags the household. A country with a single Country Manager cannot decide a
  duplicate that manager made: add a second Country Manager. On a closed distribution Move and Reverse need a reopen
  first (Keep does not).
- **Tokens and cards.** Distribution tokens are shown once (bulk issue); only SHA-256 hashes are stored. A token is
  valid while its distribution is pending or scheduled. The scan rate limit is in memory per API process: do not run
  more than one API task until it moves to a shared store.
- **Closing.** Close is blocked while any collection waits for an exchange rate (Finance confirms the day's rate
  first). Closing without a signed sheet is allowed and shows the "closed without sheet" alert until one is attached.
  Reopen needs `approve_overrides` and a reason.
- **Smoke test.** `scripts/staging-smoke-3b.ts` (staging only; refuses without `APP_ENV=staging`) creates rows tagged
  `smoke-3b` (a location, a partner, a pending distribution), lists them and leaves them for you to deactivate or cancel.
- **Arabic review.** The Phase 3b Arabic strings are listed for a native reviewer in
  `docs/plans/2026-12-15-phase-3b-arabic-review.md`; the decisions taken without the user are in
  `docs/plans/2026-12-15-phase-3b-rulings.md`.

### Phase 4a (PDF exports) operator notes

- **Worker image and memory.** The worker image now includes Debian's `chromium` (worker only; the API image is unchanged)
  and runs it as the non-root `node` user with Chromium's own sandbox on, JavaScript off and every non-`data:` request
  aborted. The worker container is `mem_limit: 768m` with `shm_size: 256m` on the t4g.small (2 GB RAM + 2 GB swap).
  PDF jobs run one at a time (`PDF_CONCURRENCY: "1"`). Upgrade trigger: if `docker stats` shows the worker near 768m
  during an export, or exports are slow, move the host to a t4g.medium instead of raising the limit further.
- **Files bucket.** Exports are stored under `exports/` and expire after 7 days (older noncurrent versions after 1 day).
  The worker reads `FILES_BUCKET` from `worker.env` (rendered from SSM `/bms/files-bucket`).
- **arm64 check (required before the first real export).** The pipeline builds the worker for `linux/arm64`, but the
  developer machine cannot run arm64 containers (no emulation), so the Chromium and PDF checks ran on `linux/amd64`
  only. After the first staging deploy of this phase, with the user's approval, run on the host:
  `docker compose exec worker /usr/bin/chromium --version` and
  `docker compose exec worker node_modules/.bin/tsx scripts/pdf-image-check.ts`
  (it renders an Arabic table with the sandbox on, checks `%PDF-`, and that no chromium process is left). Do not trigger
  a real export until it prints `"ok":true`.
  If the sandbox fails (Docker's default seccomp profile may block Chromium's user-namespace sandbox even though Podman passed): (1) run the in-image
  check on the host; (2) on a sandbox error expect seccomp: the Chromium seccomp profile `infra/compose/chromium-seccomp.json` is now shipped to `/opt/bms/chromium-seccomp.json` and attached via
  `security_opt: ["seccomp=/opt/bms/chromium-seccomp.json"]` on the `worker` service in `infra/compose/docker-compose.yml`; (3) `--no-sandbox` only with the
  user's explicit approval, recorded as a decision; (4) no real export until the check passes. Details: `phase-4a-dashboard-exports.md`.

Migration rule (every release): migrations must be backward-compatible with the previous release, because old and new API containers run side by side during a deploy. Add, backfill, then remove in a later release.
Edge note: when the CloudFront distribution changes, the OriginSecretSync resource re-sets the origin header, and `/api` may return 403 for a short window.

Settings: a release of the commit that already runs applies changed values from Parameter Store (only the containers concerned restart).

Rollback: there is one path. If the new tag is not healthy, deploy.sh restores the tag that was running before the release and the job fails. A failed migration never touches running containers. A migration that already ran stays applied, which is why it must be backward-compatible.

### Field app (Phase 3c) operator notes

Parameter names follow the existing convention (`/bms/...`, one environment per account).

1. **Create the signing key (operator, once per environment).** On a trusted machine run
   `npx tsx scripts/field-signing-key.ts ./field-key.txt`. It writes the private key (Ed25519 seed, base64) only to that
   file (mode 0600, never overwritten) and prints the public key, the key id and the `put-parameter` command. Never paste the
   private key into chat, tickets or logs.
2. **Store it.** `aws ssm put-parameter --name /bms/field-signing-key --type SecureString --value file://./field-key.txt`
   (add `--overwrite` only when rotating), then delete `field-key.txt`. CDK never creates or holds this value. Keep the
   printed public key for the app build. The API derives the key id from the private key (override with
   `FIELD_SIGNING_PUBLIC_KEY_ID` only if needed).
3. **Preview, then deploy.** `npx cdk diff bms-<env>-identity` shows the new `FieldClient` user pool client, the
   `FieldClientId` output and the `/bms/field-app-min-version` parameter (`0.0.0`). Review the diff, then the operator runs
   `npx cdk deploy bms-<env>-identity` with approval. The pipeline does not deploy infrastructure.
4. **Roll out the API.** The next API deploy renders `FIELD_SIGNING_KEY` and `FIELD_APP_MIN_VERSION` into the API env file.
   In production the API refuses to start without `FIELD_SIGNING_KEY` (a missing key shows in the container log at boot).
   Optionally set `/bms/field-online-timeout-ms` to a positive whole number for `FIELD_ONLINE_TIMEOUT_MS` (default 3000 ms). To force an upgrade, raise
   `/bms/field-app-min-version` and redeploy the API (or re-run render-env); older apps are then refused with a clear message.
5. **Build the APK** from `apps/field` with this environment's values: the `FieldClientId` output (identity stack), the Cognito
   domain (`VITE_COGNITO_DOMAIN` output, no `https://`), the API base URL and the public key from step 1, for example
   `flutter build apk --debug --dart-define=COGNITO_CLIENT_ID=<FieldClientId> --dart-define=COGNITO_DOMAIN=<domain> --dart-define=API_BASE_URL=<url> --dart-define=FIELD_SIGNING_PUBLIC_KEY=<public key>`
   (settings are read in `apps/field/lib/env.dart`). This is the test app; the production app is built with `scripts/field-release-apk.ps1`
   (`field-app-release.md`). The sign-in redirect is `us.thirdpillar.field.test://auth` for the test app and `us.thirdpillar.field://auth` for production.
6. **The FieldClient app client.** The `FieldClient` user pool client (step 3) is a public client with no secret: Authorization Code with
   PKCE, scopes openid, email and profile, and one callback and sign-out URL: the one of step 5 for this environment. It uses the
   same identity providers as the web client, so staff sign in with the same accounts. A different callback scheme in the app
   build would fail at Cognito with `redirect_mismatch`. Staff must be users of the environment (created or invited in the
   web app); a user with no role in the country signs in but is refused by the API with the reason.
7. **Checklist before the first 3c deploy to an environment** (nothing here is done by the pipeline):
   (a) `/bms/field-signing-key` exists (step 2: the API will not boot without it); (b) the identity stack was reviewed with
   `cdk diff` and deployed (step 3); (c) `/bms/field-app-min-version` is `0.0.0` until a build is out, then the build's version;
   (d) verify the configured timeout or the 3000 ms default from `GET /api/field/config`;
   (e) the APK is built with this environment's `FIELD_SIGNING_PUBLIC_KEY` (step 5): an app with another key refuses every package
   with "the package signature did not verify". The parameter names carry no environment segment (`/bms/...`) because each
   environment has its own account.
8. **Smoke test.** `scripts/staging-smoke-3c.ts` (staging only: it refuses unless `APP_ENV=staging` and the host is
   `staging.thirdpillar.us`: `production-launch.md`, part 2) creates a location and a scheduled distribution tagged `smoke-3c` with one test family on its list,
   signs in as the field client with an ID token, registers a test device, downloads one package, checks the Ed25519
   signature and every chunk hash, sends one sync batch with one test handover and sends it again (it must answer
   `replay`). It needs `SMOKE_API_URL`, `SMOKE_COUNTRY_ID`, `SMOKE_PROGRAM_ID`, `SMOKE_HOUSEHOLD_ID` (a test family you create by
   hand, named `smoke-3c`), `SMOKE_SESSION` and `SMOKE_CSRF` (a Country Manager's browser cookies), `SMOKE_ID_TOKEN` (that
   person's ID token from the FieldClient hosted UI) and `SMOKE_FIELD_PUBLIC_KEY` (step 1). It removes nothing: cancel the
   distribution, deactivate the location and revoke the test device from the user's Devices tab afterwards. It has not been run
   (3c is not deployed). The Android emulator run (`flutter test integration_test`) has not been run either; see
   `docs/plans/2026-12-15-phase-3c-rulings.md`, "Needs the user's decision".

## Staging deploy context (current)

**Staging still runs in `us-east-1`** until `move-staging-to-europe.md` is done; `-c region` is required for every real account. Every script
needs `AWS_REGION` set to the same region, and the GitHub environment `staging` needs the variable `AWS_REGION`.

Since 2026-12-13 staging runs on its domain: viewers use `https://app.thirdpillar.us` and CloudFront reaches the host
over HTTPS at `origin.thirdpillar.us` (`switch-to-domain.md`). **Every** staging `cdk` command uses this context:

```bash
STAGING_CTX="-c env=staging -c region=us-east-1 -c account=479323463192 -c originProtocol=https -c originDomain=origin.thirdpillar.us -c sesDomain=thirdpillar.us -c sesCognito=false -c appDomain=app.thirdpillar.us -c appCertificateArn=arn:aws:acm:us-east-1:479323463192:certificate/b5de075e-b350-42d3-86ad-2bc4940fd989 -c githubRepo=ahmedhmmad@9095455/thirdpillarus@1491001273 -c authDomain=auth.thirdpillar.us -c authCertificateArn=arn:aws:acm:us-east-1:479323463192:certificate/8f98f0e8-8afa-4ffa-91f5-2856a5c1f337"
cd infra && npx cdk diff -e bms-staging-<stack> $STAGING_CTX   # then the same with deploy
```

Since 2026-12-16 the Cognito sign-in page is also at `https://auth.thirdpillar.us` (`authDomain`, a DNS-only Cloudflare CNAME to the
identity stack output `AuthDomainCloudFrontTarget`); the old `bms-staging-479323463192.auth.us-east-1.amazoncognito.com` address still works.
Without `authDomain`/`authCertificateArn` a deploy would delete the custom sign-in domain and break sign-in for the web build.

**Monitoring stack only:** `bms-staging-monitoring` also needs the alert addresses and the account budget (staging owns
the account's one budget while prod is not in the account). Without them a deploy removes the alert e-mail subscriptions
and the monthly budget. The addresses are not kept in the repo; read the current ones from the topic:

```bash
TOPIC=$(aws sns list-topics --query "Topics[?contains(TopicArn,'bms-staging')].TopicArn" --output text)
STAGING_ALERT_EMAILS=$(aws sns list-subscriptions-by-topic --topic-arn "$TOPIC" --query "Subscriptions[?Protocol=='email'].Endpoint" --output text | tr '\t' ',')
npx cdk diff -e bms-staging-monitoring $STAGING_CTX -c alertEmail="$STAGING_ALERT_EMAILS" -c accountBudget=true   # must show no differences
```

A command with `-c originProtocol=http`, or without `originDomain`/`appDomain`/`appCertificateArn`, would move staging
back to the HTTP origin or drop the app domain (Cognito would then redirect to the CloudFront address). Always run
`cdk diff` first: on an unchanged stack it must show no differences. Without `githubRepo`, the deploy stack's role
trust falls back to the placeholder `repo:OWNER/REPO` and every GitHub deploy stops working. The value uses GitHub's
immutable form `<owner>@<owner-id>/<repo>@<repo-id>`, which is what GitHub's OIDC `sub` claim carries for this repo.
`sesCognito=false` stays until Cognito is moved to
SES (`switch-to-domain.md` step 1a(d)).

## Staging without a domain (temporary exception; staging left it on 2026-12-13)

Staging may deploy before the organization's domain exists. Production cannot: synth throws for `env=prod` with
`originProtocol=http` or without `originDomain`.

- Deploy with `-c env=staging -c originProtocol=http` and no `originDomain`. CloudFront then reaches the Elastic IP's AWS
  DNS name (`ec2-a-b-c-d.compute-1.amazonaws.com`, compute output `HostPublicDnsName`) over HTTP on port 80; the host SG
  admits port 80 from the CloudFront origin-facing prefix list only. Viewers still use HTTPS on the `*.cloudfront.net`
  address. Omit `sesDomain`: Cognito then uses its own default sender (an unverified SES domain would make the user pool
  fail to deploy). Later the SES identity is created and verified first (`-c sesCognito=false`), and only then wired to
  Cognito (`switch-to-domain.md` step 1a).
- Step 3 SSM values: `/bms/origin-protocol=http`, `/bms/app-base-url=https://<dxxxx>.cloudfront.net`. Skip
  `/bms/origin-domain` and `/bms/origin-tls/*` (Caddy listens on :80 with no certificate).
- `/bms/email-from` (worker sender) must be an SES-verified **email address** while there is no domain. Verify one you
  control, then store it:

  ```bash
  aws sesv2 create-email-identity --region us-east-1 --email-identity bms-staging@<your-mailbox-domain>
  # open the "Amazon Web Services – Email Address Verification Request" mail and click the link, then confirm:
  aws sesv2 get-email-identity --region us-east-1 --email-identity bms-staging@<your-mailbox-domain> --query VerifiedForSendingStatus
  aws ssm put-parameter --region us-east-1 --type String --name /bms/email-from --value bms-staging@<your-mailbox-domain>
  ```

  Each test recipient must be verified the same way (sandbox).
- `/bms/audit-bucket`: the `AuditBucketName` output of `bms-staging-data`:

  ```bash
  aws ssm put-parameter --region us-east-1 --type String --name /bms/audit-bucket --value "$(aws cloudformation describe-stacks \
    --region us-east-1 --stack-name bms-staging-data --query "Stacks[0].Outputs[?OutputKey=='AuditBucketName'].OutputValue" --output text)"
  ```
- Skip step 6 (no DNS). In step 7, check that `http://<EIP>` and `https://<EIP>` time out.
- **Test accounts and test data only**: CloudFront to origin traffic is unencrypted in this mode.
- **SES stays in the sandbox**; do not request production access. Only verified recipient addresses receive mail.
- The origin secret header is still enforced by the API and rotated every 30 days.
- Moving to the real domain is configuration only: `docs/runbooks/switch-to-domain.md` (ends with an immediate secret
  rotation).

## Budget (one per account)

`bms-account-monthly` (83 USD) covers the whole account and is measured **before credits and refunds**
(`IncludeCredit=false`, `IncludeRefund=false`), so the nonprofit credit does not hide spend. Alerts at 50, 80 and 100%
of actual cost and 100% of forecast go to the SNS alert topic. Production has an account of its own, so each account has its own budget:
production creates it by default, staging keeps `-c accountBudget=true`. Staging's account is the management account, whose budget also
counts the member accounts, so that alert covers both together.

## Stopping staging

```bash
infra/scripts/staging-stop.sh    # stops the EC2 host, then RDS
infra/scripts/staging-start.sh   # starts RDS, waits for it, starts EC2, waits for API /health (via SSM)
```

Both use the region in `AWS_REGION`, find the instance and database from the `bms-staging-compute` / `bms-staging-data`
stack outputs (`HostInstanceId`, `DbInstanceId`), refuse `ENV_NAME` other than staging, and refuse an instance not tagged
`bms:patch-group=staging`.

RDS starts itself again after 7 days stopped. The staging compute stack has a daily EventBridge rule (05:00 UTC) and a
small Lambda that stops RDS again if it is running while the host is stopped. (EventBridge is used here only for
staging infrastructure housekeeping, never for app jobs.)

Still billed while stopped (approximate, us-east-1): EBS gp3 30 GB (~2.4 USD/month), RDS storage 20 GB gp2 plus
backups beyond the free allowance (~2.3 USD/month), the Elastic IP (public IPv4, ~3.6 USD/month whether attached or
not), KMS keys (1 USD/month each), CloudWatch log storage, the S3 buckets and the CloudFront distribution (requests only).

## Deleting staging

Staging is built to be removable: on staging, the data and web buckets, the CloudTrail bucket, ECR repos (emptied on
delete), log groups, backup vaults, KMS keys and RDS are all `DESTROY`. The web bucket is emptied automatically; the
audit bucket uses governance-mode Object Lock (1 day) and the backup vaults governance-mode Vault Lock (1-2 days).

Recovery points on staging expire after 1 day, so most of the week there is no AWS Backup copy; RDS point-in-time
recovery (1-day retention on staging, 14 on prod) covers that window.

Order:

1. Stop the trail so nothing new lands in its bucket:
   `aws cloudtrail stop-logging --region us-east-1 --name <trail ARN from bms-staging-monitoring>`.
2. Wait one day after the last write/backup (or remove locked versions with `--bypass-governance-retention` as
   `BmsAdmin`). Empty the files, audit and trail buckets (all versions) and delete the recovery points in
   `bms-staging` and `bms-staging-dr`.
3. `npx cdk destroy --all $STAGING_CTX` (the context from "Staging deploy context" above).

What remains afterwards, to delete by hand if wanted:

- KMS keys: in a 7-day pending-deletion window, then gone.
- The RDS final snapshot is not taken (DESTROY); RDS automated backups are deleted with the instance.
- The RDS log group `/aws/rds/instance/<id>/postgresql` and the Lambda log groups CDK does not own (custom-resource
  provider and OriginSecretSync, created by Lambda itself).
- SSM parameters under `/bms/*` (created by scripts, not CDK) and the SES identities verified by hand.
- The CDK bootstrap stack `CDKToolkit` (shared with prod; keep it).

## Sign-in page branding

The Cognito sign-in page uses managed login (the newer version, `ManagedLoginVersion: 2`) with a branding style created by
the identity stack (`LoginBranding`). Colours come from `infra/assets/managed-login/settings.json` and the logo from
`infra/assets/managed-login/logo.webp` (a copy of the placeholder `apps/web/public/brand/logo-600.webp`; replace both
together when the final logo arrives). Managed login requires the Essentials or Plus feature plan; the staging pool is on
Essentials, so there is no plan change. Fonts cannot be set in managed login (accepted).

- Deploy (operator step, like the other infra changes here; the GitHub pipeline only ships the app and never runs cdk).
  Sign in as the admin SSO profile (`aws sso login`), then check first and deploy:
  `cd infra && npx cdk diff -e bms-staging-identity $STAGING_CTX` (the context from "Staging deploy context" above; the
  branding was first deployed on 2026-12-13, while staging was still in HTTP mode)
  The diff should show only `LoginBranding` added and the `HostedUi` domain modified (`ManagedLoginVersion`); then run the
  same command with `deploy` in place of `diff`. `-e` (--exclusively) matters: identity depends on edge and compute,
  and edge's OriginSecretSync changes on every synth, so without it those stacks would deploy too. `sesDomain` is needed
  so the SES identity is not shown as destroyed. Nothing is replaced.
- Optional two-step sign-in (2026-12-14): the pool's MFA is OPTIONAL (TOTP only), an email change only takes effect
  once the new address is verified (`keepOriginal: email`), and the web client gains the scope
  `aws.cognito.signin.user.admin` (requested only by the two-step page's "Sign in again to continue").
  **Deploy the identity stack BEFORE the web build that requests the new scope**, otherwise that sign-in fails. The
  Playwright visual snapshots for the sidebar, the Users create form and the Manage tile change and need updating.
  - **Pre-deploy check (staging first, then prod), BEFORE switching MFA from REQUIRED to OPTIONAL.** With REQUIRED,
    Cognito challenges every user; with OPTIONAL it only challenges users whose TOTP is enabled in their MFA settings.
    For an existing admin who enrolled an authenticator:
    `aws cognito-idp admin-get-user --user-pool-id <pool id> --username <email>` and confirm `UserMFASettingList`
    contains `SOFTWARE_TOKEN_MFA`. If it is empty or missing, run for each enrolled user, before the switch:
    `aws cognito-idp admin-set-user-mfa-preference --user-pool-id <pool id> --username <email> --software-token-mfa-settings Enabled=true,PreferredMfa=true`
    (otherwise OPTIONAL silently stops asking them for a code). Check again with `admin-get-user`.
  - **Release checklist, in this order:**
    1. Identity stack: `cd infra && npx cdk diff -e bms-<env>-identity $STAGING_CTX` (the prod context for prod); the diff must show the user pool
       **updated in place** (`MfaConfiguration`, `UserAttributeUpdateSettings`) and the web client's
       `AllowedOAuthScopes` modified, with no replacement. Then the same command with `deploy`.
    2. API release (the `/api/me/mfa` and `/api/users/:id/mfa-reset` routes, and the System Admin route).
    3. Web release (the two-step page, which requests the new scope).
    4. On the environment: an enrolled admin is still asked for a code at sign-in; the two-step page opens, offers
       "Sign in again to continue", and comes back to the page.
- Expect a brief gap: the domain switches to managed login v2 before the branding resource exists, so sign-in may be
  briefly unavailable during the deploy and users may have to sign in again. Deploy at a quiet time.
- Check on staging: `/login` > Sign in shows the logo, cream page and navy button, and the Google and Microsoft buttons
  (where configured) still work.
- Arabic, checked on staging on 2026-12-13: managed login does not offer Arabic or RTL. A `lang=ar` request returns the
  English page (`<html lang="en">`). The app's own `/login` page is bilingual; the Cognito step after it is English
  only. Whether to accept this or replace managed login with our own sign-in screens is an open product decision.
- Deployed to staging on 2026-12-13: the domain is on managed login v2 and the branding is attached; the page shows the
  logo, the cream page and the navy button. No Google or Microsoft sign-in is configured on the staging pool.

### Public pages (Phase 4b): the database role grant

The API's public pool runs `set role app_public`. An environment bootstrapped before 4b must get the new bootstrap line
once, as the RDS master (over the same SSM port-forward as step 4; verify-full TLS):
`grant app_public to bms_api with inherit false, set true;`. Without it every `/api/public/*` call answers
`internal_error` ("permission denied to set role"). Check with
`select pg_has_role('bms_api','app_public','SET'), pg_has_role('bms_api','app_public','USAGE');` → `true, false`.
Staging: done 2026-12-19. Production: pending, before its first 4b deploy.

### Public pages (Phase 4b): the rate-counter key

The public digital ID counts requests in `rate_counters` under keys that are HMAC-SHA256 of the address or token with a server-side key, so a leaked table does not reveal addresses. Before the first 4b deploy to an environment (operator, once): `openssl rand -base64 32`, then `aws ssm put-parameter --name /bms/public-rate-key --type SecureString --value <the value>` (never paste it into chat or logs). `infra/scripts/render-env.sh` renders it as `PUBLIC_RATE_KEY` into the API env file only; in production the API refuses to start without it (at least 32 characters). Rotating it restarts every counter window, which is harmless.
