import { Duration, RemovalPolicy, Stack, StackProps } from 'aws-cdk-lib';
import * as backup from 'aws-cdk-lib/aws-backup';
import * as events from 'aws-cdk-lib/aws-events';
import * as kms from 'aws-cdk-lib/aws-kms';
import { Construct } from 'constructs';
import { REGIONS, regionOf, type BmsConfig } from './config';
import type { DataStack } from './data-stack';

/**
 * Prod: Vault Lock in governance for 3 days, then compliance (retention can never be shortened), 7-365 days.
 * Staging: governance mode only (no ChangeableForDays, so the lock stays removable) with min 1 day and max 2 days (CDK requires max > min; 1 day is the AWS minimum), the
 * smallest window allowed, so staging can be deleted at any time.
 */
export function vaultLock(config: BmsConfig): backup.LockConfiguration {
  return config.envName === 'staging'
    ? { minRetention: Duration.days(1), maxRetention: Duration.days(2) }
    : { minRetention: Duration.days(7), maxRetention: Duration.days(365), changeableFor: Duration.days(3) };
}
const recoveryPointRetention = (config: BmsConfig) => Duration.days(config.envName === 'staging' ? 1 : 35);
// Prod: kept, except when the first creation fails (a retry would stop on the vault's fixed name).
const removal = (config: BmsConfig) =>
  (config.envName === 'staging' ? RemovalPolicy.DESTROY : RemovalPolicy.RETAIN_ON_UPDATE_OR_DELETE);

/** Destination vault in the second region (REGIONS.drRegion) for the weekly copy. */
export class BackupDrStack extends Stack {
  readonly vault: backup.BackupVault;
  constructor(scope: Construct, id: string, props: StackProps & { config: BmsConfig }) {
    super(scope, id, props);
    const key = new kms.Key(this, 'DrKey', { enableKeyRotation: true, description: 'BMS DR backup vault', removalPolicy: removal(props.config) });
    this.vault = new backup.BackupVault(this, 'DrVault', {
      backupVaultName: `bms-${props.config.envName}-dr`,
      encryptionKey: key,
      // A vault is deleted only when empty: staging recovery points expire after 1 day.
      removalPolicy: removal(props.config),
      lockConfiguration: vaultLock(props.config),
    });
  }
  static vaultArn(config: BmsConfig): string {
    return `arn:aws:backup:${REGIONS[regionOf(config)].drRegion}:${config.account}:backup-vault:bms-${config.envName}-dr`;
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
      encryptionKey: data.dataKey,
      removalPolicy: removal(config),
      lockConfiguration: vaultLock(config),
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
          // Must fit inside the vault lock's min/max retention.
          deleteAfter: recoveryPointRetention(config),
          copyActions: copyTargets.map((c) => ({ ...c, deleteAfter: recoveryPointRetention(config) })),
        }),
      ],
    });
    plan.addSelection('Rds', { resources: [backup.BackupResource.fromRdsDatabaseInstance(data.db)] });
  }
}
