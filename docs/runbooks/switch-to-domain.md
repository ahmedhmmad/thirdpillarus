# Switch staging from the no-domain mode to HTTPS on the real domain

> Moving staging from `app.` to `staging.thirdpillar.us` is `production-launch.md`, part 2.

> **Staging status:** switched on 2026-12-13 (`app.thirdpillar.us`, origin `origin.thirdpillar.us`). The current deploy
> context is in `first-deploy.md`, "Staging deploy context". Sections 2 (renewal) and 3 (the security group note) apply
> to every later run, including prod.

Staging can run before the organization's domain exists (see `first-deploy.md`, "Staging without a domain"). In that
mode viewers use the CloudFront `*.cloudfront.net` address over HTTPS, CloudFront reaches the EC2 host over **HTTP on
port 80** at the Elastic IP's AWS DNS name (`ec2-a-b-c-d.compute-1.amazonaws.com`), and the host SG admits port 80
from the CloudFront origin-facing prefix list only. This runbook moves staging to the target shape: HTTPS to an origin
domain, optional custom app domain, and SES on the real domain. It is configuration only (CDK context and SSM values);
no code changes.

Production never runs the HTTP mode: `cdk synth` throws for `env=prod` with `originProtocol=http` or without
`originDomain`.

## Rules while staging has no domain

- **Test accounts and test data only.** Origin traffic between CloudFront and EC2 is unencrypted in this mode. Do not
  create real beneficiaries, staff accounts or any personal data.
- **SES stays in the sandbox.** Do not request SES production access. Only verified recipient addresses (SES console,
  Verified identities) receive mail; invites to anyone else fail. Verify each tester's address first.
- The origin secret header is still required by the API in both modes and keeps rotating every 30 days.

Placeholders below: `example.org` = the organization's domain, `origin.example.org` = origin name,
`app.example.org` = optional app name, `<EIP>` = `HostPublicIp` output of `bms-staging-compute`.

## 1. DNS records

Create these at the domain's DNS provider. The origin A record and DMARC can be created now; the DKIM CNAME values exist
only after the SES identity is created in step 1a (SES console, Verified identities > the domain > "Publish DNS records",
or `aws sesv2 get-email-identity --email-identity example.org --query DkimAttributes.Tokens`).

| Purpose | Type | Name | Value |
|---|---|---|---|
| Origin | A | `origin.example.org` | `<EIP>` (TTL 300) |
| SES DKIM (Easy DKIM, 3 records) | CNAME | `<token1>._domainkey.example.org` | `<token1>.dkim.amazonses.com` |
| | CNAME | `<token2>._domainkey.example.org` | `<token2>.dkim.amazonses.com` |
| | CNAME | `<token3>._domainkey.example.org` | `<token3>.dkim.amazonses.com` |
| SES MAIL FROM (optional, recommended) | MX | `mail.example.org` | `10 feedback-smtp.us-east-1.amazonses.com` |
| | TXT | `mail.example.org` | `"v=spf1 include:amazonses.com ~all"` |
| DMARC | TXT | `_dmarc.example.org` | `"v=DMARC1; p=none; rua=mailto:dmarc@example.org"` (tighten to `quarantine` later) |
| App domain (optional) | CNAME | `app.example.org` | the distribution's `dxxxx.cloudfront.net` |
| ACM validation (optional, app domain only) | CNAME | from ACM (`_xxxx.app.example.org`) | from ACM (`_yyyy.acm-validations.aws.`) |

MAIL FROM: set the custom MAIL FROM domain `mail.example.org` on the SES identity (console, "Custom MAIL FROM domain")
after the identity exists.

App domain (optional): request an ACM certificate **in us-east-1** for `app.example.org` (DNS validation), publish its
validation CNAME and wait for "Issued":

```bash
aws acm request-certificate --region us-east-1 --domain-name app.example.org --validation-method DNS
aws acm describe-certificate --region us-east-1 --certificate-arn <arn> \
  --query 'Certificate.[Status,DomainValidationOptions[0].ResourceRecord]'   # add the CNAME; repeat until ISSUED
```

Then deploy with `-c appDomain=app.example.org -c appCertificateArn=<arn>` (step 3): the edge stack adds the alternate
domain and certificate to the distribution (the CloudFront address keeps working too), and Cognito's callback and
sign-out URLs move to the app domain. Sign-in then works only from the app domain. Everything else in this runbook works
without it.

Check: `dig +short origin.example.org` returns `<EIP>`; SES shows the domain "Verified" with DKIM "Successful".

> The commands below name `us-east-1`, where staging was when this was written. For an environment in Europe use `eu-central-1`, except for ACM
> certificates of the app and sign-in addresses, which stay in `us-east-1`.

## 1a. SES domain identity first, Cognito later

Cognito rejects an SES source that is not verified, and the DKIM records cannot exist before the identity does. So the
identity is created and verified **before** Cognito is pointed at it. Never set `sesDomain` without `sesCognito=false`
until the domain shows Verified, or the identity stack fails and rolls back.

```bash
cd infra
# (a) create the identity only; Cognito keeps its default sender. Staging stays in http mode for now.
npx cdk deploy -e bms-staging-identity -c env=staging -c account=<acct> -c alertEmail=<ops> \
  -c originProtocol=http -c sesDomain=example.org -c sesCognito=false
# (Out-of-band alternative: aws sesv2 create-email-identity --email-identity example.org. CDK then fails to create the
#  same identity, so prefer the CDK path above.)
# (b) publish the three DKIM CNAMEs from step 1 (tokens from the command in step 1).
# (c) wait for Verified:
aws sesv2 get-email-identity --region us-east-1 --email-identity example.org \
  --query '{verified:VerifiedForSendingStatus,dkim:DkimAttributes.Status}'   # repeat until true / SUCCESS
```

(d) Only then drop `sesCognito=false` (step 3), which wires Cognito to SES.

## 2. Origin certificate (SSM)

CloudFront requires a publicly trusted certificate on the origin for `origin.example.org`.

**Decision: the operator issues it with ACME DNS-01 and stores it in SSM; Caddy loads it from files (`auto_https off`).**
Why not Caddy's automatic HTTPS: HTTP-01 needs Let's Encrypt to reach port 80 and TLS-ALPN-01 needs 443, but the host SG
admits only CloudFront's origin-facing prefix list, and opening either port to the internet (even during issuance)
would break the "CloudFront only" rule. DNS-01 inside Caddy would need a custom Caddy build with a DNS-provider module
and DNS API credentials living on the host, a larger blast radius than an operator-held credential. If that trade-off is
later accepted, it is a Caddyfile snippet change (a `tls { dns <provider> ... }` block) plus a custom image.

DNS for thirdpillar.us is on Cloudflare. The operator holds a Cloudflare API token limited to the one zone with
**Zone: DNS: Edit** and **Zone: Zone: Read** (lego needs Read to find the zone), 1-year expiry, no IP filter, stored
outside the repo (on the operator machine: `%USERPROFILE%\.secrets\cloudflare-dns-token.txt`). lego writes and removes
the `_acme-challenge` TXT record itself. No email is needed for the ACME account.

```bash
# lego from https://github.com/go-acme/lego/releases (check the zip against the release checksums file)
export CF_DNS_API_TOKEN="$(tr -d '\r\n ' < ~/.secrets/cloudflare-dns-token.txt)"
lego run --accept-tos --account-id bms-staging --dns cloudflare --dns.resolvers 1.1.1.1:53 \
  --domains origin.example.org --path ~/.secrets/lego
```

**SSM size limit:** a standard parameter holds at most 4 KB. The Let's Encrypt chain lego writes (leaf, YE1, Root YE
cross-signed by ISRG Root X2, ISRG Root X2 cross-signed by X1) is about 4.9 KB. Store the first three certificates only:
CloudFront trusts ISRG Root X2, and the last one is only for clients that trust X1 alone. (Advanced parameters would
avoid the trim but cost money.)

```bash
C=~/.secrets/lego/certificates/origin.example.org.crt
awk '/BEGIN CERTIFICATE/{n++} n<=3' "$C" > ~/.secrets/lego/origin-chain.pem     # leaf + 2 intermediates, < 4 KB
aws ssm put-parameter --region us-east-1 --type SecureString --overwrite --name /bms/origin-tls/cert --value "$(cat ~/.secrets/lego/origin-chain.pem)"
aws ssm put-parameter --region us-east-1 --type SecureString --overwrite --name /bms/origin-tls/key  --value "$(cat ~/.secrets/lego/certificates/origin.example.org.key)"
```

If the chain lego returns changes shape, check the subjects (`openssl x509 -noout -subject -issuer` on each) before
trimming. After the switch, `/api/me` through CloudFront answering 401 (not 502) proves CloudFront accepts the chain.

**Automatic renewal:** `.github/workflows/renew-origin-cert.yml` runs every Monday and on demand: staging, and production once the repository variable
`PROD_CERT_RENEWAL` is `on` (production uses the GitHub environment `prod-cert`: `production-launch.md`, 3.6, 4.4 and 5.4). It runs
`infra/scripts/renew-origin-cert.sh` with the deploy role. When 30 days or fewer are left it renews, trims the chain,
stores both parameters, reloads only Caddy (`deploy.sh tls-reload`) and checks that `/api/me` through CloudFront answers
401. If that check fails it puts the previous certificate back and the job fails (GitHub emails the repository admins).
It needs the GitHub environment secret `CLOUDFLARE_DNS_API_TOKEN` (the token above), the existing `AWS_DEPLOY_ROLE_ARN`
and `INSTANCE_ID` variables, and the SSM permissions on the deploy role (deploy stack). To renew now: Actions >
"Renew origin certificate" > Run workflow, with "force".

By hand, if the workflow is unavailable: the same lego command with `renew` in place of `run`, the same trim and the two `put-parameter`
calls, then step 5's refresh. The staging certificate issued on 2026-12-13 expires on 2027-03-13 (renew by
2027-02-11); the Cloudflare token expires on 2027-12-13.

## 3. CDK context changes (redeploy)

Set the context for staging (in `cdk.json` `context`, or on the command line):

- `originProtocol=https` (or remove it: https is the default)
- `originDomain=origin.example.org`
- `sesDomain=example.org` **without** `sesCognito=false`, only after step 1a shows Verified (and
  `emailFrom=no-reply@example.org` if a different sender on that domain is wanted)
- `appDomain=app.example.org` and `appCertificateArn=<arn>` once the certificate is Issued; Cognito callback and sign-out URLs come from it (or from
  the CloudFront domain when absent). No manual Cognito edits.

Order, with the SSM values of step 4 already written (they are read only at the next render):

```bash
cd infra
CTX="-c env=staging -c account=<acct> -c originProtocol=https -c originDomain=origin.example.org -c sesDomain=example.org -c alertEmail=<ops>"
npx cdk diff  --all $CTX      # expect: SG ingress 80 -> 443; CloudFront origin domain + https-only; Lambda ORIGIN_DOMAIN; Cognito From
# One stack at a time (-e: exclusively, so CDK does not pull network forward as a dependency):
npx cdk deploy -e bms-staging-compute  $CTX   # outputs only; the Elastic IP export is unchanged
npx cdk deploy -e bms-staging-edge     $CTX   # CloudFront -> https://origin.example.org; re-runs OriginSecretSync
npx cdk deploy -e bms-staging-network  $CTX   # SG 80 -> 443 (CloudFront prefix list only)
npx cdk deploy -e bms-staging-identity $CTX   # Cognito sends through the verified SES domain
```

`cdk deploy` of the edge stack re-runs OriginSecretSync, which writes the current secret onto the new origin.

**Expected outage**: once the edge change has propagated, CloudFront calls 443 while the SG and Caddy still serve 80, so
`/api` fails until the network deploy and step 5 complete. Deploying network last keeps port 80 open (and the old origin
working) during CloudFront's propagation, so the window is the network update plus step 5. Run step 5 immediately.
Staging only; acceptable.

**Security group rule limit:** CloudFront's origin-facing prefix list counts as many rules, and CloudFormation adds the
443 rule before it removes the 80 rule, so the network deploy can fail with "The maximum number of rules per security
group has been reached" and roll back (as on 2026-12-13). Port 80 is unused once the edge change is live, so revoke it by
hand and deploy network again; the cleanup step then finds it already gone:

```bash
aws ec2 revoke-security-group-ingress --region us-east-1 --group-id <HostSg id> \
  --ip-permissions 'IpProtocol=tcp,FromPort=80,ToPort=80,PrefixListIds=[{PrefixListId=pl-3b927c52}]'
npx cdk deploy -e bms-staging-network $CTX
```

## 4. SSM updates

```bash
R=--region=us-east-1
aws ssm put-parameter $R --type String --overwrite --name /bms/origin-protocol --value https
aws ssm put-parameter $R --type String --overwrite --name /bms/origin-domain   --value origin.example.org
aws ssm put-parameter $R --type String --overwrite --name /bms/email-from      --value no-reply@example.org
# Only if the app domain alias is live:
aws ssm put-parameter $R --type String --overwrite --name /bms/app-base-url    --value https://app.example.org
# /bms/cookie-domain: leave unset (host-only cookies).
```

## 5. Re-render the host config and restart Caddy

Either dispatch a normal deploy of a **new** tag (any new commit: `release` runs `render-env.sh`), or refresh in place
via SSM Run Command:

```bash
aws ssm send-command --region us-east-1 --instance-ids <instance-id> --document-name AWS-RunShellScript \
  --parameters 'commands=["set -euo pipefail","cd /opt/bms","./scripts/render-env.sh","export REGISTRY=<acct>.dkr.ecr.us-east-1.amazonaws.com/bms/staging TAG=$(cat current-tag) LOG_GROUP=/bms/staging/containers","docker compose up -d"]'
```

`render-env.sh` now writes `ORIGIN_PORT=443`, `CADDY_SITE_ADDRESS=https://origin.example.org`, `CADDY_TLS=tls_files`
and the certificate files; compose re-creates Caddy publishing 443 only (and the api/worker for the new env values).

## 6. Rotate the origin secret immediately

The secret was sent in cleartext between CloudFront and EC2 while in HTTP mode. The API accepts the current and the
previous SSM version, so rotate **twice**, waiting for CloudFront to finish deploying in between, so neither accepted
value was ever sent over HTTP:

```bash
FN=$(aws lambda list-functions --region us-east-1 --query "Functions[?contains(FunctionName,'bms-staging-edge-RotateOriginSecret')].FunctionName | [0]" --output text)
DIST=<DISTRIBUTION_ID>
aws lambda invoke --region us-east-1 --function-name "$FN" --cli-binary-format raw-in-base64-out --payload '{}' /dev/stdout
aws cloudfront wait distribution-deployed --id "$DIST"
aws lambda invoke --region us-east-1 --function-name "$FN" --cli-binary-format raw-in-base64-out --payload '{}' /dev/stdout
aws cloudfront wait distribution-deployed --id "$DIST"
```

Expect `/api` to answer **403 for up to 5 minutes** after the second rotation: the API caches the accepted values for
5 minutes (`origin.guard.ts`), and two rotations in a row move past both cached values. It recovers by itself. (On
Windows Git Bash, `/dev/stdout` is not a valid output file for the AWS CLI; give a real file path instead.)

(The payload `{}` is what the 30-day schedule sends: the handler rotates. Each call repairs any SSM/CloudFront mismatch
first.)

## 7. Verify

- `curl -m 5 http://<EIP>/api/me` and `curl -m 5 -k https://<EIP>/api/me` both time out (SG: CloudFront only).
- `aws ec2 describe-security-groups` for the host SG: exactly one ingress, tcp 443, source `pl-3b927c52`.
- `https://<app address>/` loads; sign-in through the Cognito hosted UI returns to `/login` and lands in the app.
- `curl -s -o /dev/null -w '%{http_code}' https://<app address>/api/me` returns 401 (reached the API), not 502/403.
- An invite to a verified test address arrives from `no-reply@example.org` with DKIM pass.

## Rollback

**After a rollback the origin secret travels between CloudFront and EC2 in cleartext again**, together with all API
traffic; the "test data only" rule applies again, and step 6 (rotate twice) must be repeated after the next switch.

Reverse the configuration: `aws ssm put-parameter ... /bms/origin-protocol --value http`, deploy with
`-c originProtocol=http` (drop `originDomain` to use the EIP DNS name again), run step 5, and rotate the secret once.
The Elastic IP export exists in both modes, so stacks switch in either direction without export errors. SES and DNS
records can stay. Re-apply the "Rules while staging has no domain" above.
