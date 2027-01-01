import { App } from 'aws-cdk-lib';
import { BackupVaultAccountStack } from './backup-account-stack';
import { BackupDrStack, BackupStack } from './backup-stack';
import { ComputeStack } from './compute-stack';
import { DataStack } from './data-stack';
import { CLOUDFRONT_REGION, REGIONS, regionOf, resolveOriginProtocol, type BmsConfig } from './config';
import { DeployStack } from './deploy-stack';
import { EdgeStack } from './edge-stack';
import { IdentityStack } from './identity-stack';
import { MonitoringStack } from './monitoring-stack';
import { NetworkStack } from './network-stack';
import { EdgeAlarmStack, EdgeWafStack } from './us-stacks';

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
  /** Only outside us-east-1, and only with enableWaf / extraAlarms (us-stacks.ts). */
  edgeWaf?: EdgeWafStack;
  edgeAlarm?: EdgeAlarmStack;
}

export function buildApp(config: BmsConfig, app: App = new App()): BmsStacks {
  const region = regionOf(config);
  // Validates before any construct exists: prod can never synth in HTTP-origin mode or without an origin domain.
  resolveOriginProtocol(config);
  const env = { account: config.account, region };
  const n = (s: string) => `bms-${config.envName}-${s}`;

  const network = new NetworkStack(app, n('network'), { env, config });
  const data = new DataStack(app, n('data'), { env, config, vpc: network.vpc, dbSg: network.dbSg });
  const compute = new ComputeStack(app, n('compute'), { env, config, network, data });
  const usEnv = { account: config.account, region: CLOUDFRONT_REGION };
  const needsWaf = region !== CLOUDFRONT_REGION && config.enableWaf === true;
  const needsAlarm = region !== CLOUDFRONT_REGION && config.extraAlarms === true;
  const edgeWaf = needsWaf ? new EdgeWafStack(app, n('edge-waf'), { env: usEnv, config, crossRegionReferences: true }) : undefined;
  const edge = new EdgeStack(app, n('edge'), {
    env, config, data, compute,
    ...(needsWaf || needsAlarm ? { crossRegionReferences: true } : {}),
    ...(edgeWaf ? { webAclArn: edgeWaf.webAclArn } : {}),
  });
  const edgeAlarm = needsAlarm
    ? new EdgeAlarmStack(app, n('edge-alarm'), { env: usEnv, config, crossRegionReferences: true, distributionId: edge.distribution.distributionId })
    : undefined;
  const identity = new IdentityStack(app, n('identity'), { env, config, cloudFrontDomain: edge.distribution.distributionDomainName, hostRole: compute.hostRole });
  const backupDr = new BackupDrStack(app, n('backup-dr'), { env: { account: config.account, region: REGIONS[region].drRegion }, config });
  const backup = new BackupStack(app, n('backup'), { env, config, data });
  backup.addDependency(backupDr);
  const monitoring = new MonitoringStack(app, n('monitoring'), { env, config, compute, data, edge });
  const deploy = new DeployStack(app, n('deploy'), { env, config, compute, edge, data });
  const backupAccount = config.backupAccountId
    ? new BackupVaultAccountStack(app, 'bms-backup-account-vault', {
        env: { account: config.backupAccountId, region },
        sourceAccount: config.account,
        organizationId: config.organizationId,
      })
    : undefined;
  return { network, data, compute, edge, identity, backup, backupDr, monitoring, deploy, ...(backupAccount ? { backupAccount } : {}), ...(edgeWaf ? { edgeWaf } : {}), ...(edgeAlarm ? { edgeAlarm } : {}) };
}
