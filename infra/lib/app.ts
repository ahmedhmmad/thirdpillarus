import { App } from 'aws-cdk-lib';
import { BackupVaultAccountStack } from './backup-account-stack';
import { BackupDrStack, BackupStack } from './backup-stack';
import { ComputeStack } from './compute-stack';
import { DataStack } from './data-stack';
import { DR_REGION, PRIMARY_REGION, resolveOriginProtocol, type BmsConfig } from './config';
import { DeployStack } from './deploy-stack';
import { EdgeStack } from './edge-stack';
import { IdentityStack } from './identity-stack';
import { MonitoringStack } from './monitoring-stack';
import { NetworkStack } from './network-stack';

export interface BmsStacks {
  network: NetworkStack;
  data: DataStack;
  compute: ComputeStack;
  edge: EdgeStack;
  identity: IdentityStack;
  backup: BackupStack;
  backupDr: BackupDrStack;
  monitoring: MonitoringStack;
  deploy: DeployStack;
  /** Only when config.backupAccountId is set; deployed into the bms-backup account. */
  backupAccount?: BackupVaultAccountStack;
}

export function buildApp(config: BmsConfig, app: App = new App()): BmsStacks {
  if ((config.region ?? PRIMARY_REGION) !== PRIMARY_REGION) {
    // The CloudFront origin-facing prefix list id in network-stack is specific to us-east-1.
    throw new Error(`Only ${PRIMARY_REGION} is supported (got ${config.region})`);
  }
  // Validates before any construct exists: prod can never synth in HTTP-origin mode or without an origin domain.
  resolveOriginProtocol(config);
  const env = { account: config.account, region: config.region ?? PRIMARY_REGION };
  const n = (s: string) => `bms-${config.envName}-${s}`;

  const network = new NetworkStack(app, n('network'), { env, config });
  const data = new DataStack(app, n('data'), { env, config, vpc: network.vpc, dbSg: network.dbSg });
  const compute = new ComputeStack(app, n('compute'), { env, config, network, data });
  const edge = new EdgeStack(app, n('edge'), { env, config, data, compute });
  const identity = new IdentityStack(app, n('identity'), { env, config, cloudFrontDomain: edge.distribution.distributionDomainName, hostRole: compute.hostRole });
  const backupDr = new BackupDrStack(app, n('backup-dr'), { env: { account: config.account, region: DR_REGION }, config });
  const backup = new BackupStack(app, n('backup'), { env, config, data });
  backup.addDependency(backupDr);
  const monitoring = new MonitoringStack(app, n('monitoring'), { env, config, compute, data, edge });
  const deploy = new DeployStack(app, n('deploy'), { env, config, compute, edge, data });
  const backupAccount = config.backupAccountId
    ? new BackupVaultAccountStack(app, 'bms-backup-account-vault', {
        env: { account: config.backupAccountId, region: PRIMARY_REGION },
        sourceAccount: config.account,
        organizationId: config.organizationId,
      })
    : undefined;
  return { network, data, compute, edge, identity, backup, backupDr, monitoring, deploy, ...(backupAccount ? { backupAccount } : {}) };
}
