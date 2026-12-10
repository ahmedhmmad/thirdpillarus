# Second account for backup copies (bms-backup)

Goal: prod's weekly RDS recovery point is also copied into a separate account, so a compromise of the main account
cannot delete every copy. Staging never copies cross-account (cost; enforced in CDK).

Status: **planned, not created.** Nothing in CDK or the scripts creates the Organization or any account. The copy stays
off (`crossAccountCopyVaultArn` unset) until every step below is done.

Account roles:

- **479323463192 stays the management account** of the Organization. The nonprofit credit is on this account, and
  credits on the management account are shared with member accounts, so bms-backup's (small) costs are covered too.
- **bms-backup** is a new member account. It needs a new, unused email address from the user (e.g. a group mailbox
  `aws-backup@<org domain>`), not tied to one person.

Region: **us-east-1** for the backup-account vault. It is the same region as the source vault: AWS Backup supports
cross-account copy within a region for every resource type, including RDS. Regional DR is already covered by the
in-account us-west-2 copy, so the separate account adds account isolation, not a third region.

---

## Do only after the user confirms the nonprofit credit is redeemed and active on 479323463192

Run these in order, signed in to 479323463192 with admin (Identity Center `BmsAdmin`, or root for step 1 if
Identity Center does not exist yet).

1. **Create the Organization** (all features):
   ```bash
   aws organizations create-organization --feature-set ALL
   ```
   479323463192 becomes the management account. Accept the verification email sent to the account's root address.
2. **Create the bms-backup member account** (email from the user):
   ```bash
   aws organizations create-account --email <backup-account-email> --account-name bms-backup
   aws organizations list-create-account-status --states IN_PROGRESS SUCCEEDED --query 'CreateAccountStatuses[].[AccountName,State,AccountId]'
   ```
   Note the new account id (`<BACKUP_ID>`). Set MFA on its root user (password reset via the email) and confirm it has
   no root access keys (`access.md`).
3. **Enable cross-account backup** for the Organization:
   ```bash
   aws backup update-global-settings --region us-east-1 --global-settings isCrossAccountBackupEnabled=true
   aws organizations enable-aws-service-access --service-principal backup.amazonaws.com
   ```
   (Console equivalent: AWS Backup > Settings > Cross-account management > Cross-account backup: **Turn on**.)

---

## Deploy the vault (after the section above)

4. **Bootstrap CDK in bms-backup**, trusting the main account for deployments. With credentials for bms-backup
   (Identity Center assignment, or `OrganizationAccountAccessRole` assumed from 479323463192):
   ```bash
   cd infra
   npx cdk bootstrap aws://<BACKUP_ID>/us-east-1 --trust 479323463192 \
     --cloudformation-execution-policies arn:aws:iam::aws:policy/AdministratorAccess
   ```
5. **Deploy the stack** from the main account (the bootstrap trust lets it deploy cross-account):
   ```bash
   npx cdk deploy bms-backup-account-vault -c env=prod -c account=479323463192 \
     -c originDomain=<origin> -c sesDomain=<domain> -c alertEmail=<ops> -c backupAccountId=<BACKUP_ID>
   ```
   It creates: KMS key `XAccountKey`, vault `bms-prod-xacct` (Vault Lock: governance 3 days, then compliance, 7-365
   days), and an access policy allowing `backup:CopyIntoBackupVault` from 479323463192 only. Output:
   `CrossAccountCopyVaultArn`.
6. **Set the ARN in prod context** and redeploy prod data and backup stacks:
   ```bash
   npx cdk deploy bms-prod-data bms-prod-backup -c env=prod ... \
     -c crossAccountCopyVaultArn=arn:aws:backup:us-east-1:<BACKUP_ID>:backup-vault:bms-prod-xacct
   ```
   This adds the copy action to the weekly plan and lets bms-backup use the prod data key to read the copied recovery
   point (`BackupAccountCopy` key-policy statement). Record the value in `cdk.json` context so it is not lost.
7. **Verify** after the next Sunday run (or start an on-demand copy job from the latest recovery point): AWS Backup >
   Jobs > Copy jobs shows `COMPLETED`, and the recovery point is listed in `bms-prod-xacct` in bms-backup.

Rollback: remove `crossAccountCopyVaultArn` from context and redeploy `bms-prod-backup`. Copies already in the
compliance-locked vault stay until their retention ends.
