# Move staging to Europe (Frankfurt)

Owner, 2026-12-31: staging and production both live in Europe. Region `eu-central-1` (Frankfurt), second backup copy in `eu-west-1`
(Ireland). Production does not exist yet: it is simply created there (`production-launch.md`). This list is for staging, which runs in
`us-east-1`. **None of it has been run**: the code was checked offline only, so read every `diff`.

**How:** the old staging is deleted, then a new, empty one is created. An AWS environment cannot be moved, and both cannot stand side by side
in one account: the deploy role, the CloudFront policies and the sign-in address allow one owner each. Staging holds test data only.
Expect **about a day or two without staging**, mostly waiting: locked test backups and audit files expire after 1 to 2 days, DNS and mail
checks take up to hours.

**What is lost:** every test family, test user, uploaded file and setting of staging. Write down first what you want to type in again
(country settings, Twilio and Turnstile values from their own consoles).

**What stays in the US, because AWS allows nothing else:** the certificates of the web and sign-in addresses, and, only if switched on, the
CloudFront firewall and the CloudFront failure alarm (stacks `edge-waf` and `edge-alarm`). None of them stores family data. CloudFront itself
delivers from the location nearest to the visitor. Twilio and Meta still process messages in the US.

**Marks** as in `production-launch.md`: `[money]`, `[DNS]`, `[secret]`, `[one-way]`. All commands: Git Bash, from the repository root, on `main`.

## 1. Before anything is deleted
1. **Counsel** knows that hosting moves to Germany, with a copy in Ireland (design, "Legal check").
2. **Price:** compare in the AWS calculator. The estimates in the documents are for the US.
3. **CloudFront's list** (the server accepts connections from it only). It must print the id in `infra/lib/config.ts` (`pl-a3a144ca`); if not, stop:
```bash
export AWS_PROFILE=bms-staging AWS_REGION=eu-central-1 MSYS_NO_PATHCONV=1
aws sso login
aws ec2 describe-managed-prefix-lists --filters Name=prefix-list-name,Values=com.amazonaws.global.cloudfront.origin-facing --query 'PrefixLists[0].PrefixListId' --output text
```
4. **Certificate for the new address** `[DNS]`, in `us-east-1`. Staging takes the name approved for it, `staging.thirdpillar.us`, so
   `app.thirdpillar.us` becomes free for production:
```bash
aws acm request-certificate --region us-east-1 --domain-name staging.thirdpillar.us --validation-method DNS
aws acm describe-certificate --region us-east-1 --certificate-arn <arn> --query 'Certificate.[Status,DomainValidationOptions[].ResourceRecord]'
```
   Add the shown CNAME in Cloudflare ("DNS only") and wait for `ISSUED`.
5. **Server image**, for `hostAmiId` below:
```bash
aws ssm get-parameter --name /aws/service/ami-amazon-linux-latest/al2023-ami-kernel-6.1-arm64 --query Parameter.Value --output text
```

## 2. Delete the old staging `[one-way]`
Follow `first-deploy.md`, "Deleting staging", with its US context and `AWS_REGION=us-east-1`. Its last command deletes everything at once:
first look twice at the account and at `-c region=us-east-1`. The old user pool is kept by design: delete it by hand. Also delete the
parameters `/bms/*` in `us-east-1`, and in Cloudflare the CNAMEs `app` and `auth`.
- **Check:** CloudFormation in `us-east-1` and `us-west-2` lists no `bms-staging-*` stack.

## 3. Create the new one `[money]`
```bash
export AWS_PROFILE=bms-staging AWS_REGION=eu-central-1 MSYS_NO_PATHCONV=1
STAGING_CTX="-c env=staging -c region=eu-central-1 -c account=479323463192 -c originProtocol=https -c originDomain=origin.thirdpillar.us -c sesDomain=thirdpillar.us -c sesCognito=false -c appDomain=staging.thirdpillar.us -c appCertificateArn=<arn of 1.4> -c githubRepo=ahmedhmmad@9095455/thirdpillarus@1491001273 -c authDomain=auth.thirdpillar.us -c authCertificateArn=arn:aws:acm:us-east-1:479323463192:certificate/8f98f0e8-8afa-4ffa-91f5-2856a5c1f337 -c hostAmiId=<ami of 1.5>"
cd infra
npx cdk bootstrap aws://479323463192/eu-central-1 aws://479323463192/eu-west-1
for s in network data compute edge identity backup-dr backup deploy; do npx cdk deploy -e bms-staging-$s $STAGING_CTX || break; done
npx cdk deploy -e bms-staging-monitoring $STAGING_CTX -c alertEmail=<addresses> -c accountBudget=true
cd ..
```
If the first creation of a stack fails, see `production-launch.md`, 3.3. Then write this context in `first-deploy.md`, "Staging deploy context".

## 4. DNS and mail `[DNS]`
In Cloudflare, all "DNS only":

| Type | Name | Value |
|---|---|---|
| A | `origin` | output `HostPublicIp` of `bms-staging-compute` |
| CNAME | `staging` | the new distribution's `dxxxx.cloudfront.net` |
| CNAME | `auth` | output `AuthDomainCloudFrontTarget` of `bms-staging-identity` |
| 3 x CNAME | `<token>._domainkey` | `<token>.dkim.amazonses.com`; the old three can go |

```bash
aws sesv2 get-email-identity --email-identity thirdpillar.us --query '[VerifiedForSendingStatus,DkimAttributes.Tokens]'
```
Mail starts again in the SES sandbox of the new region: only verified addresses receive it. Permission from before does not move with us.
A custom MAIL FROM record, if there is one, changes to `feedback-smtp.eu-central-1.amazonses.com`.

## 5. Settings, secrets, database `[secret]`
1. `bash infra/scripts/seed-params.sh`, then by hand the values it lists at its end, from the new stack outputs. `/bms/app-base-url` is
   `https://staging.thirdpillar.us`; `/bms/email-family-from` is the shared inbox.
2. A new list-signing key: `production-launch.md`, 4.2.
3. The empty database: `production-launch.md`, 4.3, with the staging profile and `bms-staging-data`.
4. GitHub, environment `staging`: every variable from the new outputs, and **`AWS_REGION` = `VITE_COGNITO_REGION` = `eu-central-1`**. A release stops
   in its first step when the two differ.
5. First certificate of the server: Actions > "Renew origin certificate" > environment `staging`.

## 6. Release and check
1. Actions > Deploy > branch `main`, environment `staging`.
2. First System Admin: `first-admin.md`. Then country settings, Twilio and Turnstile again in the app. In Turnstile's own console add the host name
   `staging.thirdpillar.us`; Twilio's webhook addresses change to it too.
3. **Check:**
   - `https://staging.thirdpillar.us/api/me` answers 401, and sign-in works;
   - a file uploads and opens;
   - a test email arrives;
   - `staging-stop.sh` and `staging-start.sh` work with `AWS_REGION=eu-central-1`;
   - from an office in the region, screens open faster than before (the reason for moving besides the law);
   - a restore drill, before production relies on the backups.

## Undo
Until step 2 nothing has changed. After it: the same steps with `-c region=us-east-1` build staging in the US again, empty.
