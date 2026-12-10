import { App } from 'aws-cdk-lib';
import { BackupDrStack, BackupStack } from './backup-stack';
import { ComputeStack } from './compute-stack';
import { DataStack } from './data-stack';
import { DR_REGION, PRIMARY_REGION, type BmsConfig } from './config';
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
}

export function buildApp(config: BmsConfig, app: App = new App()): BmsStacks {
  if ((config.region ?? PRIMARY_REGION) !== PRIMARY_REGION) {
    // The CloudFront origin-facing prefix list id in network-stack is specific to us-east-1.
    throw new Error(`Only ${PRIMARY_REGION} is supported (got ${config.region})`);
  }
  const env = { account: config.account, region: config.region ?? PRIMARY_REGION };
  const n = (s: string) => `bms-${config.envName}-${s}`;

  const network = new NetworkStack(app, n('network'), { env });
  const data = new DataStack(app, n('data'), { env, config, vpc: network.vpc, dbSg: network.dbSg });
  const compute = new ComputeStack(app, n('compute'), { env, config, network, data });
  const edge = new EdgeStack(app, n('edge'), { env, config, data });
  const identity = new IdentityStack(app, n('identity'), { env, config, cloudFrontDomain: edge.distribution.distributionDomainName });
  const backupDr = new BackupDrStack(app, n('backup-dr'), { env: { account: config.account, region: DR_REGION }, config });
  const backup = new BackupStack(app, n('backup'), { env, config, data });
  backup.addDependency(backupDr);
  const monitoring = new MonitoringStack(app, n('monitoring'), { env, config, compute });
  const deploy = new DeployStack(app, n('deploy'), { env, config, compute, edge });
  return { network, data, compute, edge, identity, backup, backupDr, monitoring, deploy };
}
