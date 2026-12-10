import { Duration, RemovalPolicy, Stack, StackProps } from 'aws-cdk-lib';
import * as backup from 'aws-cdk-lib/aws-backup';
import * as events from 'aws-cdk-lib/aws-events';
import * as kms from 'aws-cdk-lib/aws-kms';
import { Construct } from 'constructs';
import { DR_REGION, type BmsConfig } from './config';
import type { DataStack } from './data-stack';

/** us-west-2 destination vault for the weekly copy. */
export class BackupDrStack extends Stack {
  readonly vault: backup.BackupVault;
  constructor(scope: Construct, id: string, props: StackProps & { config: BmsConfig }) {
    super(scope, id, props);
    const key = new kms.Key(this, 'DrKey', { enableKeyRotation: true, description: 'BMS DR backup vault', removalPolicy: RemovalPolicy.RETAIN });
    this.vault = new backup.BackupVault(this, 'DrVault', {
      backupVaultName: `bms-${props.config.envName}-dr`,
      encryptionKey: key,
      removalPolicy: RemovalPolicy.RETAIN,
      lockConfiguration: { minRetention: Duration.days(7), maxRetention: Duration.days(365), changeableFor: Duration.days(3) },
    });
  }
  static vaultArn(config: BmsConfig): string {
    return `arn:aws:backup:${DR_REGION}:${config.account}:backup-vault:bms-${config.envName}-dr`;
  }
}

export interface BackupStackProps extends StackProps {
  config: BmsConfig;
  data: DataStack;
}

export class BackupStack extends Stack {
  readonly vault: backup.BackupVault;

  constructor(scope: Construct, id: string, props: BackupStackProps) {
    super(scope, id, props);
    const { config, data } = props;
    this.vault = new backup.BackupVault(this, 'Vault', {
      backupVaultName: `bms-${config.envName}`,
      encryptionKey: data.backupKey,
      removalPolicy: RemovalPolicy.RETAIN,
      // Governance for 3 days, then compliance-locked: retention can no longer be shortened.
      lockConfiguration: { minRetention: Duration.days(7), maxRetention: Duration.days(365), changeableFor: Duration.days(3) },
    });

    const copyTargets = [
      { destinationBackupVault: backup.BackupVault.fromBackupVaultArn(this, 'DrRef', BackupDrStack.vaultArn(config)) },
      ...(config.crossAccountCopyVaultArn
        ? [{ destinationBackupVault: backup.BackupVault.fromBackupVaultArn(this, 'XAccountRef', config.crossAccountCopyVaultArn) }]
        : []),
    ];
    const plan = new backup.BackupPlan(this, 'Plan', {
      backupPlanName: `bms-${config.envName}-weekly`,
      backupVault: this.vault,
      backupPlanRules: [
        new backup.BackupPlanRule({
          ruleName: 'weekly-copy',
          scheduleExpression: events.Schedule.cron({ minute: '0', hour: '3', weekDay: 'SUN' }),
          deleteAfter: Duration.days(35),
          copyActions: copyTargets.map((c) => ({ ...c, deleteAfter: Duration.days(35) })),
        }),
      ],
    });
    plan.addSelection('Rds', { resources: [backup.BackupResource.fromRdsDatabaseInstance(data.db)] });
  }
}
