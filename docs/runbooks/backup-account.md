# Second account for backup copies (bms-backup)

Goal: prod's weekly RDS recovery point is also copied into a separate account, so a compromise of the main account
cannot delete every copy. Staging never copies cross-account (cost; enforced in CDK).

Status: **planned, not created.** Nothing in CDK or the scripts creates the Organization or any account. The copy stays
off (`crossAccountCopyVaultArn` unset) until every step below is done.

Account roles:

- **`<PROD_ID>`** is the production account `bms-prod` (`production-launch.md`, step 1.1), a member account. It is not the management account.
- **479323463192 stays the management account** of the Organization; staging lives there. The nonprofit credit is on this account, and
  credits on the management account are shared with member accounts, so bms-backup's (small) costs are covered too.
- **bms-backup** is a new member account. It needs a new, unused email address from the user (e.g. a group mailbox
  `aws-backup@<org domain>`), not tied to one person.

Region: **eu-central-1** for the backup-account vault. It is the same region as the source vault: AWS Backup supports
cross-account copy within a region for every resource type, including RDS. Regional DR is already covered by the
in-account eu-west-1 copy, so the separate account adds account isolation, not a third region.

---

## Do only after the user confirms the nonprofit credit is redeemed and active on 479323463192

These are the very first actions in the account (see `access.md`, "Order"). Run them in order.

1. **Create the Organization** (all features), as **root** with MFA, in the console (AWS Organizations > Create an
   organization) or CloudShell:
   ```bash
   aws organizations create-organization --feature-set ALL
   aws organizations describe-organization --query Organization.Id --output text   # o-xxxx: keep as <ORG_ID>
   ```
   479323463192 becomes the management account. Accept the verification email sent to the account's root address.
1a. **Enable IAM Identity Center** and create `BmsAdmin` (1 h, MFA required) exactly as in `access.md`, still as root.
   Root then signs out; every following step runs as `BmsAdmin` via `aws sso login`.
2. **Create the bms-backup member account** (email from the user):
   ```bash
   aws organizations create-account --email <backup-account-email> --account-name bms-backup
   aws organizations list-create-account-status --states IN_PROGRESS SUCCEEDED --query 'CreateAccountStatuses[].[AccountName,State,AccountId]'
   ```
   Note the new account id (`<BACKUP_ID>`). Set MFA on its root user (password reset via the email) and confirm it has
   no root access keys (`access.md`).
3. **Enable cross-account backup** for the Organization:
   ```bash
   # Trusted access first, then the AWS Backup setting.
   aws organizations enable-aws-service-access --service-principal backup.amazonaws.com
   aws backup update-global-settings --region eu-central-1 --global-settings isCrossAccountBackupEnabled=true
   ```
   (Console equivalent: AWS Backup > Settings > Cross-account management > Cross-account backup: **Turn on**.)

---

## Deploy the vault (after the section above)

4. **Bootstrap CDK in bms-backup**, trusting the production account for deployments. With credentials for bms-backup
   (Identity Center assignment, or `OrganizationAccountAccessRole` assumed from 479323463192):
   ```bash
   infra/node_modules/.bin/cdk bootstrap aws://<BACKUP_ID>/eu-central-1 --trust <PROD_ID> \
     --cloudformation-execution-policies arn:aws:iam::aws:policy/AdministratorAccess
   ```
5. **Deploy the stack** from the production account (the bootstrap trust lets it deploy cross-account). Add `backupAccountId=<BACKUP_ID>` and
   `organizationId=<ORG_ID>` to the production settings file (`production-launch.md`, step 3.1), then:
   ```bash
   bash infra/scripts/prod-cdk.sh deploy backup-account
   ```
   It creates: KMS key `XAccountKey`, vault `bms-prod-xacct` (Vault Lock: governance 3 days, then compliance, 7-365
   days), and an access policy allowing `backup:CopyIntoBackupVault` from the production account only, and only for principals
   in the Organization (`aws:PrincipalOrgID`). Output:
   `CrossAccountCopyVaultArn`.
6. **Add the vault to the settings file** (`crossAccountCopyVaultArn=arn:aws:backup:eu-central-1:<BACKUP_ID>:backup-vault:bms-prod-xacct`) and
   redeploy the data and backup stacks:
   ```bash
   bash infra/scripts/prod-cdk.sh diff data backup
   bash infra/scripts/prod-cdk.sh deploy data backup
   ```
   This adds the copy action to the weekly plan and lets bms-backup use the prod data key to read the copied recovery
   point (`BackupAccountCopy` key-policy statement: only via AWS Backup or RDS, only within the Organization). The other System Admin's copy of the settings file needs the new lines too.
7. **Verify** after the next Sunday run (or start an on-demand copy job from the latest recovery point): AWS Backup >
   Jobs > Copy jobs shows `COMPLETED`, and the recovery point is listed in `bms-prod-xacct` in bms-backup.

Rollback: remove `crossAccountCopyVaultArn` from context and redeploy `bms-prod-backup`. Copies already in the
compliance-locked vault stay until their retention ends.
