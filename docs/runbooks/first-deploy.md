# First deploy of an environment (operator steps, not in the pipeline)

**Precondition: no AWS resource is created (no `cdk deploy`, no SSM parameter, no Organization, nothing else) until the
user confirms that the nonprofit credit is redeemed and active on account 479323463192.**

The pipeline (`.github/workflows/deploy.yml`) handles every release. These steps happen once per environment, in this order, by an operator. See also `infra/README.md`.
1. `cdk deploy` the stacks (network, data, compute, edge, identity, backup, monitoring) for `-c env=staging|prod`.
2. The `bms-<env>-deploy` stack creates the GitHub OIDC deploy role (`bms-<env>-github-deploy`) and prints the stack outputs the pipeline needs. Deploy it with `-c githubRepo=ahmedhmmad/thirdpillarus` (the SHA-1 repo; never the archived `thirdpillarus-sha256-old`) (trust is `repo:<owner>/<repo>:environment:<env>`; if staging and prod share an account, pass `-c githubOidcProviderArn=<arn>` to the second one). In GitHub Settings > Environments create `staging` and `prod`, and **require reviewers on `prod`** (it is also the only gate on the role, since the trust condition is the environment name). Set environment variables from the stack outputs: `AWS_DEPLOY_ROLE_ARN` (DeployRoleArn), `INSTANCE_ID`, `WEB_BUCKET`, `DISTRIBUTION_ID`, and `VITE_COGNITO_USER_POOL_ID`, `VITE_COGNITO_CLIENT_ID`, `VITE_COGNITO_DOMAIN`, `VITE_COGNITO_REGION` (identity stack outputs). The role is scoped to this environment's ECR repos, `ssm:SendCommand` on this instance and AWS-RunShellScript, the web bucket and one distribution. Prod can be dispatched manually only from `main`.
3. `infra/scripts/seed-params.sh`, then set `/bms/db/host`, `/bms/cognito/*`, `/bms/audit-bucket` (data stack output `AuditBucketName`), `/bms/app-base-url` (`https://` + the app or CloudFront domain), `/bms/email-from`, `/bms/origin-protocol` (`https`), `/bms/origin-domain`, `/bms/origin-tls/{cert,key}`.
4. First-ever migration must run as the RDS master (0001 creates the roles): through an SSM port-forward to RDS via the host, run `DATABASE_URL=<master url> pnpm tsx db/run-migrate.ts`.
5. Run `db-bootstrap.sql` as the master with `psql -v` passwords from SSM (see its header). Idempotent.
6. Point the origin domain A record at the host Elastic IP (`HostPublicIp` output of the compute stack).
7. Tag or dispatch a deploy. Verify the web app loads through CloudFront and that hitting the EC2 IP directly times out.

Migration rule (every release): migrations must be backward-compatible with the previous release, because old and new API containers run side by side during a deploy. Add, backfill, then remove in a later release.
Edge note: when the CloudFront distribution changes, the OriginSecretSync resource re-sets the origin header, and `/api` may return 403 for a short window.

Rollback: there is one path. If the new tag is not healthy, deploy.sh restores the tag that was running before the release and the job fails. A failed migration never touches running containers. A migration that already ran stays applied, which is why it must be backward-compatible.

## Staging without a domain (temporary exception)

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
of actual cost and 100% of forecast go to the SNS alert topic. Only one env creates it: prod by default. While only
staging exists in the account, deploy staging with `-c accountBudget=true`; before the first prod deploy, redeploy
staging monitoring without the flag (removes it), then prod creates it.

## Stopping staging

```bash
infra/scripts/staging-stop.sh    # stops the EC2 host, then RDS
infra/scripts/staging-start.sh   # starts RDS, waits for it, starts EC2, waits for API /health (via SSM)
```

Both use `--region us-east-1`, find the instance and database from the `bms-staging-compute` / `bms-staging-data`
stack outputs (`HostInstanceId`, `DbInstanceId`), refuse `ENV_NAME` other than staging, and refuse an instance not tagged
`bms:patch-group=staging`.

RDS starts itself again after 7 days stopped. The staging compute stack has a daily EventBridge rule (05:00 UTC) and a
small Lambda that stops RDS again if it is running while the host is stopped. (EventBridge is used here only for
staging infrastructure housekeeping, never for app jobs.)

Still billed while stopped (approximate, us-east-1): EBS gp3 30 GB (~2.4 USD/month), RDS storage 20 GB gp2 plus
backups beyond the free allowance (~2.3 USD/month), the Elastic IP (public IPv4, ~3.6 USD/month whether attached or
not), KMS keys (1 USD/month each), CloudWatch log storage, the S3 buckets and the CloudFront distribution (requests only).

## Deleting staging

Staging is built to be removable: buckets, vaults, keys and RDS use `RemovalPolicy.DESTROY`, the audit bucket uses
governance-mode Object Lock (1 day), and the backup vaults use governance-mode Vault Lock (1-2 days). `cdk destroy`
still cannot delete a non-empty bucket or vault. Before destroying, wait one day after the last write/backup (or remove
locked versions with `--bypass-governance-retention` using an admin role), empty the buckets and delete the recovery
points, then `npx cdk destroy --all -c env=staging ...`. KMS keys enter a 7-day pending-deletion window. The SES
identity, SSM parameters and CloudWatch log groups (`RETAIN`) remain and are deleted by hand.
