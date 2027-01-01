# Production launch

The one ordered list from "nothing exists" to "the first office works". Follow it from top to bottom. Nothing in it has been run
against real AWS, GitHub or DNS yet: the code was checked offline only, so read every `diff` before you deploy.

**People.** *Owner*: decides, pays, holds secrets, changes DNS, approves. *Operator*: runs the commands, signed in with short-lived
access (`access.md`). One person may be both.

**Marks.** `[money]` starts a cost. `[DNS]` changes Cloudflare. `[secret]` handles a secret: type it only where the step says, never in
chat, a ticket or this repository, which is public. `[one-way]` cannot be undone.

**Addresses.** Approved: production `app.thirdpillar.us`, staging moves to `staging.thirdpillar.us`. Suggested, not yet approved:
`origin-prod.thirdpillar.us` (the server behind CloudFront; visitors never see it) and the sign-in address
`thirdpillar-bms.auth.eu-central-1.amazoncognito.com`. All are settings. **Never change or delete the `A` record of `thirdpillar.us`
itself**: the website and the sign-in address `auth.thirdpillar.us` (which stays with staging) depend on it.

**Tools.** Git Bash, Node 22, AWS CLI v2 with the Session Manager plugin, `psql` 16, `gh` (signed in as the repository owner). Run
commands from the repository root of a clean checkout of `main`, after `npx -y pnpm@9 install`.

**The check.** At any time, read-only, prints no secret:

```bash
export AWS_PROFILE=bms-prod
bash infra/scripts/prod-preflight.sh     # every FAIL line names the step below that fixes it
```

## What it costs

Monthly estimates in USD for the US region, not yet recalculated for Frankfurt (compare in the AWS calculator before 3.3), not bills: from the design (section 2), alarms and WAF from `waf.md`. Twilio and exchange rates are billed outside AWS.

| Always on in production | |
|---|---|
| Server (t4g.small, disk, public address) | ~18 |
| Database (t4g.micro, 20 GB, backups) | ~15 |
| Files, CloudFront, images | ~4 |
| Encryption keys | ~3 to 4 |
| Logs and alarms | ~3 |
| Backup copies | ~3 |
| Malware scan of uploads (required before real files; off until you switch it on, 1.3) | ~1 to 2 |
| Sign-in, mail, settings | ~1 |
| **Together** (the design says 51 to 53) | **~50 to 55** |

| Optional, all off | |
|---|---|
| Two extra alarms (failures seen by users, database storage): recommended | ~0.20 |
| Threat detection (GuardDuty) | ~3 to 5 |
| WAF for the app (`waf.md`) | ~8 to 12 |
| WAF for sign-in | ~8 to 10 |

Staging costs about 10 to 15 when on, and part of that even when stopped. The budget alert is 83 a month before credits.

---

## 1. Money and accounts

### 1.1 Production gets its own AWS account `[money]`
- **Who:** owner decides; root of the main account creates it (`access.md`, `backup-account.md` steps 1 to 2 for the commands, with the
  account name `bms-prod`).
- **Why:** settings are stored under names without an environment (`/bms/...`), so production in staging's account would overwrite
  staging. The scripts refuse it. It also keeps testers away from real families' data.
- **Do:** Organizations > Add an AWS account > `bms-prod`, with an unused group mailbox. Set MFA on its root user. In Identity Center
  assign `BmsAdmin` and `BmsReadOnly` to it, then `aws configure sso` with the profile name `bms-prod`.
- **Check:** `aws sso login --profile bms-prod && aws sts get-caller-identity --profile bms-prod` shows the new account.
- **Undo:** close the account in Organizations. An empty account costs nothing.

### 1.2 Ask early for what takes days
- **CloudFront:** a new account may be refused its first distribution until AWS verifies it. Open a support case now (Account >
  "CloudFront: account verification").
- **Mail:** the request in 5.2 can take a day or more, and needs 3.3 and 3.4 first.
- **People:** the incident contacts in `incident.md` are still blank; name the custodian of the app key (4.2).

### 1.3 Decide the paid options
- **Who:** owner. **Do:** in the settings file (3.1) remove the `#` before `enableMalwareProtection=true` (required before real files)
  and, recommended, `extraAlarms=true`. With scanning on, a file found infected cannot be opened by anyone.
- **`extraAlarms` in Europe:** the CloudFront alarm must be in `us-east-1`. After 3.3: `cdk bootstrap aws://$ACC/us-east-1`, then
  `prod-cdk.sh deploy edge edge-alarm`, and confirm its own alarm mail as in 3.5. With `enableWaf`, deploy `edge-waf` before `edge`.
- **Undo:** put the `#` back and deploy `data` and `monitoring` again.

---

## 2. Move staging to `staging.thirdpillar.us`

**If staging is rebuilt in Europe first (`move-staging-to-europe.md`), skip this part:** the new staging starts on its new name.

CloudFront allows a name on one distribution only, in any account, so staging must let go of `app.thirdpillar.us` before production
takes it. Staging answers on both names during the move, so nobody is cut off. All of part 2 uses the **staging** profile.

### 2.1 Certificate for both names `[DNS]`
```bash
export AWS_PROFILE=bms-staging AWS_REGION=us-east-1
aws acm request-certificate --domain-name staging.thirdpillar.us --subject-alternative-names app.thirdpillar.us --validation-method DNS
aws acm describe-certificate --certificate-arn <arn> --query 'Certificate.[Status,DomainValidationOptions[].ResourceRecord]'
```
- **Do:** the owner adds the shown CNAMEs in Cloudflare as "DNS only" (one may exist already). Leave them there: renewal needs them.
- **Check:** the status becomes `ISSUED`. **Cost:** none. **Undo:** delete the certificate.

### 2.2 Both names on staging `[DNS]`
Take `STAGING_CTX` from `first-deploy.md` ("Staging deploy context") and change three values: `appDomain=staging.thirdpillar.us`,
`appCertificateArn=<new arn>`, and add `-c previousAppDomain=app.thirdpillar.us`.
```bash
cd infra
for s in edge identity data; do npx cdk diff -e bms-staging-$s $STAGING_CTX; done    # read; nothing may be replaced
for s in edge identity data; do npx cdk deploy -e bms-staging-$s $STAGING_CTX; done
```
- **Do then:** Cloudflare: CNAME `staging` to the staging distribution's `dxxxx.cloudfront.net`, "DNS only".
- **Check:** `curl -s -o /dev/null -w '%{http_code}' https://staging.thirdpillar.us/api/me` answers 401, and signing in works on **both**
  addresses.
- **Undo:** deploy the three stacks with the old context.

### 2.3 Links point to the new name
```bash
MSYS_NO_PATHCONV=1 aws ssm put-parameter --type String --overwrite --name /bms/app-base-url --value https://staging.thirdpillar.us
```
- **Do then:** release staging (Actions > Deploy > staging; the commit that runs already is fine). From now on public forms and message links work on the new name only.
- **Check:** an invitation mail links to the new name. **Undo:** the old value and a release.

### 2.4 Test phones
Old test apps have `app.thirdpillar.us` built in. After production takes the name they can no longer sign in or send.
- **Do:** on every test phone open the queue and send everything. Build and install a test app with the new address, on the same
  computer as before and with a higher build number (`field-app-release.md`, "The test app").
- **Check:** each phone's queue is empty and the new app signs in. **Undo:** none needed; the old address works until 2.5.

### 2.5 Staging lets go of the old name `[DNS]`
Only when 2.4 is finished on every phone.
- **Do:** remove `-c previousAppDomain=...` from `STAGING_CTX`, `diff` and `deploy` `edge`, `identity` and `data` as in 2.2. Then delete the
  CNAME `app` in Cloudflare: CloudFront refuses a name whose DNS still points to another distribution. Write the new context in
  `first-deploy.md`.
- **Check:** `https://app.thirdpillar.us` no longer opens; `https://staging.thirdpillar.us` does.
- **Undo:** possible until 3.3: deploy 2.2 again and restore the CNAME.

---

## 3. Build production

### 3.1 The settings file
- **Who:** operator. **Do:**
```bash
export AWS_PROFILE=bms-prod AWS_REGION=eu-central-1
mkdir -p ~/.bms && cp infra/prod.env.example ~/.bms/prod.env      # outside the repository; never commit it
# the server image, once: put the result in hostAmiId=
MSYS_NO_PATHCONV=1 aws ssm get-parameter --name /aws/service/ami-amazon-linux-latest/al2023-ami-kernel-6.1-arm64 --query Parameter.Value --output text
```
  Fill in `account`, `alertEmail` (two people), `githubRepo`, `hostAmiId`. Give the second System Admin a copy: every later deploy needs
  exactly these values.
- **Check:** `bash infra/scripts/prod-cdk.sh synth` ends without an error. **Undo:** nothing was created.

### 3.2 Certificate `[DNS]`
As 2.1, with the **production** profile, `--region us-east-1` (CloudFront reads certificates only there) and only `--domain-name app.thirdpillar.us`. Can be done before part 2. Put the ARN in
`appCertificateArn`.

### 3.3 The stacks `[money]` `[one-way]`
- **Who:** operator, after the owner says go. Needs 2.5 and an issued certificate. Sign in just before (`aws sso login`): a session lasts one
  hour. If it ends on the way, sign in again and repeat the command from the stack that was not finished; finished ones do not change.
- **One-way:** the audit files are locked for 7 years from the moment they are written, and three days after the backup vaults are
  created nobody, AWS included, can shorten their retention or delete copies early. Both are intended.
```bash
ACC=<production account id>
infra/node_modules/.bin/cdk bootstrap aws://$ACC/eu-central-1 aws://$ACC/eu-west-1     # from the repository root
bash infra/scripts/prod-cdk.sh deploy network data compute edge identity backup-dr backup monitoring deploy
```
- **Check:** the preflight's "Stacks" lines are `ok`.
- **If the very first creation of a stack fails:** read the reason, delete the failed stack in CloudFormation, and look for leftovers
  that are kept on purpose (a database, a user pool, buckets). They are empty at this point: delete them by hand, or the retry leaves
  a second one that costs money. Then run the same command for that stack and the ones after it.
- **Undo:** before real data only, in the CloudFormation console (`prod-cdk.sh` cannot delete, on purpose): switch off the deletion protection of
  the database and the user pool, then delete the stacks one by one in reverse order. The database, buckets, keys, user pool, images, logs and vaults
  are kept and go on costing money until each is deleted by hand; locked audit files and backup copies cannot be.

### 3.4 DNS `[DNS]`
In Cloudflare, all "DNS only" (grey cloud):

| Type | Name | Value |
|---|---|---|
| A | `origin-prod` | output `HostPublicIp` of `bms-prod-compute` |
| CNAME | `app` | `dxxxx.cloudfront.net` of production (CloudFront console) |
| 3 x CNAME | `<token>._domainkey` | `<token>.dkim.amazonses.com` |

```bash
aws sesv2 get-email-identity --email-identity thirdpillar.us --query DkimAttributes.Tokens      # the three tokens
```
Production's three mail records stand **next to** staging's; do not replace those.
- **Check:** the preflight's lines for the server address and the mail domain (up to a few hours).
- **Undo:** delete these records only.

### 3.5 Alarm mail
Each address in `alertEmail` receives "AWS Notification - Subscription Confirmation": open the link. **Check:** preflight, "alarm
addresses are confirmed". Until then nobody is told when something breaks.

### 3.6 GitHub
- **Who:** repository owner, Settings > Environments.
- **`prod`:** required reviewers: the owner. Deployment branches: "Selected", `main` only. Untick "Allow administrators to bypass".
  Variables: `AWS_REGION` = `eu-central-1`, and from the stack outputs: `AWS_DEPLOY_ROLE_ARN` (`DeployRoleArn`), `INSTANCE_ID`, `DB_INSTANCE_ID`, `WEB_BUCKET`
  (`WebBucket`), `DISTRIBUTION_ID` from `bms-prod-deploy`; `VITE_COGNITO_USER_POOL_ID`, `VITE_COGNITO_CLIENT_ID`,
  `VITE_COGNITO_DOMAIN`, `VITE_COGNITO_REGION` from `bms-prod-identity`.
- **`prod-cert`:** no reviewers, `main` only. Variables: `AWS_REGION` = `eu-central-1`, `AWS_DEPLOY_ROLE_ARN` = output **`CertRoleArn`** (not the deploy role),
  `INSTANCE_ID`, `TLS_RELOAD_DOCUMENT` = output `TlsReloadDocument`. The secret comes in 4.4.
- **Check:** preflight, "GitHub". A release also stops in its first step when a variable is missing, or when the role, database or bucket is
  staging's. It cannot recognise staging's sign-in ids: compare those yourself.
- **Undo:** delete the environment.

---

## 4. Secrets and database

### 4.1 Settings and random secrets `[secret]`
```bash
bash infra/scripts/seed-params.sh        # creates what is missing, prints no value, never replaces
bash infra/scripts/prod-params.sh        # addresses and ids, from the stacks
```
- **Check:** preflight, "Settings in Parameter Store". Both can be run again.
- **Undo:** before the first migration, delete the parameters. **Never** replace `/bms/id-hmac-key` later: every stored ID number would
  become unfindable (`incident.md`).

### 4.2 The key that signs phone lists `[secret]`
Not the key that signs the app (that is `field-app-release.md`). Production needs its own; do not copy staging's.
```bash
npx tsx scripts/field-signing-key.ts ~/.bms/field-list-key.txt         # prints the PUBLIC key: keep it for the app
(cd ~/.bms && MSYS_NO_PATHCONV=1 aws ssm put-parameter --name /bms/field-signing-key --type SecureString --value file://field-list-key.txt)
rm ~/.bms/field-list-key.txt
```
- **Check:** preflight. **Undo:** before phones are handed out, repeat with `--overwrite`; later every phone needs a new app.

### 4.3 The empty database `[secret]`
- **Who:** operator, once. Reasons and details: `first-deploy.md` steps 4 and 5.
- **Terminal 1**, leave it open: the tunnel from `first-admin.md`, "Steps", with the production values.
- **Terminal 2:**
```bash
export AWS_PROFILE=bms-prod AWS_REGION=eu-central-1 MSYS_NO_PATHCONV=1 PGSSLMODE=verify-full PGSSLROOTCERT=infra/certs/rds-global-bundle.pem
p() { aws ssm get-parameter --with-decryption --name "/bms/$1" --query Parameter.Value --output text | tr -d '\r\n'; }
RDS_HOST="$(p db/host)"
SECRET="$(aws cloudformation describe-stack-resources --stack-name bms-prod-data \
  --query "StackResources[?ResourceType=='AWS::SecretsManager::Secret'].PhysicalResourceId" --output text | tr -d '\r\n')"
export PGPASSWORD="$(aws secretsmanager get-secret-value --secret-id "$SECRET" --query SecretString --output text \
  | node -e 'process.stdin.on("data",d=>process.stdout.write(JSON.parse(d).password))')"
MASTER="host=$RDS_HOST hostaddr=127.0.0.1 port=15432 dbname=bms user=bms_master"
migrate() {
  DATABASE_URL="postgres://bms_master:$(node -p 'encodeURIComponent(process.env.PGPASSWORD)')@$RDS_HOST:15432/bms?sslmode=verify-full&sslrootcert=$PGSSLROOTCERT" \
  TUNNEL_HOST="$RDS_HOST" NODE_OPTIONS="--require ./infra/scripts/tunnel-dns.cjs" npx tsx db/run-migrate.ts
}

migrate                                                                     # stops at 0081, "Role app_medical_facts is missing": expected
psql "$MASTER" -v ON_ERROR_STOP=1 -f infra/scripts/medical-facts-role.sql
migrate                                                                     # now reaches the end
# the passwords go in through standard input, so they are in no command line
{ for v in api worker migrator boss; do printf "\\\\set %s_pw '%s'\n" "$v" "$(p db/$v-password)"; done
  echo '\i infra/scripts/db-bootstrap.sql'; } | psql "$MASTER" -v ON_ERROR_STOP=1
unset PGPASSWORD
```
- **Check:** `migrate` ends without an error the second time; the bootstrap ends without `ERROR`. The first release (5.1) runs the
  migrations again with the normal account and must find nothing to do.
- **Undo:** the database is empty. Every command except the first `migrate` may be repeated.

### 4.4 First certificate of the server `[secret]`
- **Who:** owner. **Do:** Cloudflare > My Profile > API Tokens: a **new** token for the zone `thirdpillar.us` only, "Zone: DNS: Edit" and
  "Zone: Zone: Read", one year. Paste it as the secret `CLOUDFLARE_DNS_API_TOKEN` of the GitHub environment `prod-cert`. Then Actions >
  "Renew origin certificate" > Run workflow > branch `main`, environment `prod`.
- **Know:** this token can change every DNS record of the domain. Cloudflare cannot limit it to one name.
- **Check:** the run is green and says the first certificate was stored. **Undo:** delete the token in Cloudflare.

---

## 5. First release and first people

### 5.1 First release
- **Who:** owner. **Do:** Actions > Deploy > branch `main`, environment `prod`. GitHub asks for approval **three times**: images,
  database and server, web pages. Approve all three. Between the second and the third the server is new and the pages are still old,
  so do not leave the third waiting. A snapshot of the database is taken before the migrations, every time.
- **Check:** `https://app.thirdpillar.us` shows the sign-in page; preflight says `answers`.
- **Undo:** an unhealthy release puts the previous one back by itself; the first has no previous one, so fix and release again. After a
  bad migration: restore the snapshot into a new database: as `infra/scripts/restore-drill.md`, step 1, but with
  `aws rds restore-db-instance-from-db-snapshot --db-snapshot-identifier <snapshot> --db-instance-identifier bms-prod-restore` and the same network
  options. Point `/bms/db/host` to it and restart the containers (step 2 there, with `prod` in place of `staging`). What was saved after the snapshot is lost.
  Snapshots stay until you delete them.

### 5.2 Mail for everyone
- **Do:** SES console > Account dashboard > Request production access: transactional, staff invitations and codes only. When granted,
  delete the line `sesCognito=false` from the settings file and run `bash infra/scripts/prod-cdk.sh diff identity`, then `deploy identity`.
- **Check:** preflight, "sign-in service sends through SES"; a "forgot password" mail arrives. **Undo:** the line back, deploy again.
- Until then sign-in mail comes from Amazon's address, about 50 a day, and invitations reach only verified addresses.

### 5.3 Two System Admins `[secret]`
- **Do:** `first-admin.md`, "Production", for the first. That person signs in and creates the **second at once** from the Users screen.
  Both turn on two-step sign-in. With one, a lost phone or a holiday closes the system.
- **Know:** a System Admin cannot register or approve families or record aid. Those are the office's own people.
- **Check:** both sign in; Users lists two System Admins. **Undo:** the first cannot be removed while fewer than two would remain.

### 5.4 Certificate renewal on
- **Do:** GitHub > Settings > Secrets and variables > Actions > Variables: repository variable `PROD_CERT_RENEWAL` = `on`. Run the
  workflow of 4.4 once more, with "force": now it also reloads the running server.
- **Check:** green run, app still answers. **Undo:** delete the variable; the certificate lasts 90 days.

### 5.5 Messages stay off
Nothing to do, only to check: Messaging shows "Global pause: Paused", and the preflight says "messages to families are not sent".
Production starts that way: the pause in the app, the test sender and the list of allowed numbers on the server are separate locks. Opening
them is `messaging-live-test.md`, a decision of its own. For the public application form the owner creates a real Turnstile key (same runbook, last section); without it the form
says it cannot accept applications.

---

## 6. Backups

- **6.1 What exists:** 14 days of point-in-time recovery, a weekly copy in the vault, and a second copy in another region.
- **6.2 Drill:** `infra/scripts/restore-drill.md`, on staging, under 60 minutes, recorded in `drill-log/`. A drill older than three
  months does not count. Backups nobody has restored are a hope, not a backup.
- **6.3 First copies:** AWS Backup > Protected resources > the production database > Create on-demand backup into `bms-prod` (35 days);
  when done, copy it to `bms-prod-dr` in `eu-west-1`. Or wait for the first weekly run. **Check:** preflight, both vaults.
- **6.4 Second account `[money]` `[one-way]`:** `backup-account.md`. Recommended before many real families; not needed for the pilot.

---

## 7. Go or no-go

The owner decides with these answers in hand. **One "no" in the first table means: not yet.**

| Must be yes | How to know |
|---|---|
| `prod-preflight.sh` ends with "Nothing failed" | run it that day |
| A restore drill succeeded in the last three months | `drill-log/` |
| Two System Admins, both with two-step sign-in | Users screen |
| Alarm mail reaches two people | SNS console > topic > Publish message |
| Names and phones are filled in, off the public repository | the private copy of `incident.md` |
| The release on production is the one tested on staging | same commit in both Deploy runs |
| The signed app was installed, signed in, and a test list was handed out and sent | `field-app-release.md`, "Before handing it out" |
| The app key's backup is with the custodian, who opened it | `field-app-release.md` |
| No demo staff or test program is on production, and the one test family and location are archived and switched off | Beneficiaries, Users, Programs, Locations |

Reviews (Sharia, legal, Arabic wording) are settings and texts that can be changed later; they do not stop the launch. The owner
records which are done. Until the wakalah wording is approved, do not take money in trust for families.

---

## 8. First office

1. **One office, one Country Manager, two or three staff, about two weeks.** Keep the paper records in parallel.
2. The System Admin creates the Country Manager; the Country Manager's own people follow (`first-admin.md`, office staff rules in the
   app). The person who registers a family is never the one who approves it: the office needs at least two people from day one.
3. Country Manager: distribution locations. System Admin: programs (tick one-off where it applies). Finance: today's exchange rate.
4. Phones: install the signed app, sign in, download a list (`field-staff-quick-start.md`). A new test app on the same phone may
   stay; its icon says TEST. An old one (up to build 9) goes first, after its queue is empty (`field-app-release.md`).
5. Day 1: five to ten real families, registered and approved. Look at each file together. Day 3 to 5: one small distribution.
6. **Every evening:** all phone queues are empty, paper and system agree on families and handovers, no new alarm.
7. **Stop and call the incident lead** when a handover is missing or doubled, someone sees another country's family, or a phone is lost.
   Lost phone: System Admin > the person > Devices > wipe.
8. After two weeks the owner decides: next office, or fix first. If it must stop: keep the paper, lock the country in the app, send all
   queues. Never uninstall an app whose queue is not empty.

---

## 9. After launch

| When | What |
|---|---|
| Every release | staging first, the same commit from `main` to production, three approvals (5.1) |
| Monthly | preflight; the bill; delete old `bms-prod-pre-migrate-*` snapshots (each one costs storage) |
| Every 60 days without a commit | GitHub switches the weekly renewal off in a quiet public repository: Actions > "Renew origin certificate" > Enable. Put it in a calendar: an expired certificate closes the app |
| Quarterly | restore drill; newer server image: change `hostAmiId`, `diff compute`, deploy. It **replaces the server**: update `INSTANCE_ID` in both GitHub environments, then release again |
| Yearly | new Cloudflare token before the old one ends |
