import { CfnOutput, Duration, RemovalPolicy, Stack, StackProps } from 'aws-cdk-lib';
import * as backup from 'aws-cdk-lib/aws-backup';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as kms from 'aws-cdk-lib/aws-kms';
import { Construct } from 'constructs';

export interface BackupVaultAccountStackProps extends StackProps {
  /** The main (source, management) account that copies into this vault. */
  sourceAccount: string;
  /** Organization id; when set the copy is also limited to principals in the Organization. */
  organizationId?: string;
}

export const BACKUP_ACCOUNT_VAULT_NAME = 'bms-prod-xacct';

/**
 * Lives in the bms-backup member account, us-east-1 (same region as the source vault: AWS Backup supports
 * cross-account copy within one region for every resource type, including RDS; regional DR is already covered by the
 * in-account us-west-2 copy). Deployed separately, after the Organization steps in docs/runbooks/backup-account.md.
 * Creates no Organization and no account.
 */
export class BackupVaultAccountStack extends Stack {
  readonly vault: backup.BackupVault;

  constructor(scope: Construct, id: string, props: BackupVaultAccountStackProps) {
    super(scope, id, props);
    const key = new kms.Key(this, 'XAccountKey', {
      enableKeyRotation: true,
      description: 'BMS cross-account backup copies',
      removalPolicy: RemovalPolicy.RETAIN,
    });
    this.vault = new backup.BackupVault(this, 'XAccountVault', {
      backupVaultName: BACKUP_ACCOUNT_VAULT_NAME,
      encryptionKey: key,
      removalPolicy: RemovalPolicy.RETAIN,
      // Compliance lock after the 3-day grace period; must contain the source plan's 35-day copy retention.
      lockConfiguration: { minRetention: Duration.days(7), maxRetention: Duration.days(365), changeableFor: Duration.days(3) },
      accessPolicy: new iam.PolicyDocument({
        statements: [
          new iam.PolicyStatement({
            sid: 'AllowCopyFromSourceAccount',
            actions: ['backup:CopyIntoBackupVault'],
            resources: ['*'],
            principals: [new iam.AccountPrincipal(props.sourceAccount)],
            ...(props.organizationId ? { conditions: { StringEquals: { 'aws:PrincipalOrgID': props.organizationId } } } : {}),
          }),
        ],
      }),
    });
    new CfnOutput(this, 'CrossAccountCopyVaultArn', { value: this.vault.backupVaultArn });
  }
}
