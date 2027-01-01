import { CfnOutput, Duration, Fn, RemovalPolicy, Stack, StackProps, Tags } from 'aws-cdk-lib';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as ecr from 'aws-cdk-lib/aws-ecr';
import * as events from 'aws-cdk-lib/aws-events';
import * as targets from 'aws-cdk-lib/aws-events-targets';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as kms from 'aws-cdk-lib/aws-kms';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as ssm from 'aws-cdk-lib/aws-ssm';
import { Construct } from 'constructs';
import { REGIONS, SSM_PREFIX, regionOf, type BmsConfig } from './config';
import type { DataStack } from './data-stack';
import type { NetworkStack } from './network-stack';

export interface ComputeStackProps extends StackProps {
  config: BmsConfig;
  network: NetworkStack;
  data: DataStack;
}

const COMPOSE_VERSION = 'v2.29.7';
const COMPOSE_SHA256 = '6e9fbd5daa20dca5d7d89145081ae8155d68ef2928b497d9f85b54fe0f9dbb2c';

// Container logs use the Docker awslogs driver (see compose); the agent ships memory metrics and /var/log/messages (OOM kills).
const CW_AGENT_CONFIG = (systemGroup: string) =>
  JSON.stringify({
    metrics: {
      append_dimensions: { InstanceId: '${aws:InstanceId}' },
      metrics_collected: { mem: { measurement: ['mem_used_percent'] }, swap: { measurement: ['swap_used_percent'] } },
    },
    logs: {
      logs_collected: {
        files: {
          collect_list: [{ file_path: '/var/log/messages', log_group_name: systemGroup, log_stream_name: '{instance_id}' }],
        },
      },
    },
  });

/** Public DNS name of an EC2 address in the environment's region. */
export function ec2PublicDnsName(ip: string, config: BmsConfig): string {
  return Fn.join('', ['ec2-', Fn.join('-', Fn.split('.', ip)), `.${REGIONS[regionOf(config)].ec2DnsSuffix}`]);
}

export class ComputeStack extends Stack {
  readonly instance: ec2.Instance;
  readonly containerLogGroup: logs.LogGroup;
  readonly systemLogGroup: logs.LogGroup;
  readonly apiRepo: ecr.Repository;
  readonly workerRepo: ecr.Repository;
  /** The Elastic IP address; ec2PublicDnsName() turns it into the http-mode origin name. */
  readonly publicIp: string;
  /** The API host's instance role (the identity stack attaches its Cognito user-admin policy to it). */
  readonly hostRole: iam.Role;
  /** Encrypts the Twilio and Turnstile SecureString parameters; usable only for those parameter paths. */
  readonly messagingKey: kms.Key;

  constructor(scope: Construct, id: string, props: ComputeStackProps) {
    super(scope, id, props);
    const { network, data } = props;
    const staging = props.config.envName === 'staging';
    // Staging is deletable; prod keeps logs and images. "On update or delete": when the very first creation fails, CloudFormation
    // removes them, so the retry does not stop on names that already exist.
    const removal = staging ? RemovalPolicy.DESTROY : RemovalPolicy.RETAIN_ON_UPDATE_OR_DELETE;

    this.containerLogGroup = new logs.LogGroup(this, 'ContainerLogs', {
      logGroupName: `/bms/${props.config.envName}/containers`,
      retention: logs.RetentionDays.THREE_MONTHS,
      removalPolicy: removal,
    });
    this.systemLogGroup = new logs.LogGroup(this, 'SystemLogs', {
      logGroupName: `/bms/${props.config.envName}/system`,
      retention: logs.RetentionDays.THREE_MONTHS,
      removalPolicy: removal,
    });

    const repo = (name: string) =>
      new ecr.Repository(this, name, {
        repositoryName: `bms/${props.config.envName}/${name.toLowerCase()}`,
        imageScanOnPush: true,
        imageTagMutability: ecr.TagMutability.IMMUTABLE,
        removalPolicy: removal,
        emptyOnDelete: staging,
        lifecycleRules: [{ maxImageCount: 15 }],
      });
    this.apiRepo = repo('Api');
    this.workerRepo = repo('Worker');

    const role = new iam.Role(this, 'HostRole', {
      assumedBy: new iam.ServicePrincipal('ec2.amazonaws.com'),
      managedPolicies: [
        iam.ManagedPolicy.fromAwsManagedPolicyName('AmazonSSMManagedInstanceCore'),
        iam.ManagedPolicy.fromAwsManagedPolicyName('CloudWatchAgentServerPolicy'),
      ],
    });
    this.hostRole = role;
    this.apiRepo.grantPull(role);
    this.workerRepo.grantPull(role);
    this.containerLogGroup.grantWrite(role);
    // Secrets and params (SecureString, default aws/ssm key): the host renders them into an env file at deploy.
    role.addToPolicy(new iam.PolicyStatement({
      actions: ['ssm:GetParameter', 'ssm:GetParameters', 'ssm:GetParametersByPath', 'ssm:GetParameterHistory'],
      resources: [`arn:${this.partition}:ssm:${this.region}:${this.account}:parameter${SSM_PREFIX}/*`],
    }));
    // Explicit identity-policy statements (not bucket/key .grant*): grants on cross-stack keys would
    // write the role ARN into the key policy and create a data <-> compute dependency cycle.
    role.addToPolicy(new iam.PolicyStatement({
      actions: ['s3:GetObject', 's3:PutObject', 's3:DeleteObject', 's3:AbortMultipartUpload'],
      resources: [data.filesBucket.arnForObjects('*')],
    }));
    role.addToPolicy(new iam.PolicyStatement({ actions: ['s3:ListBucket'], resources: [data.filesBucket.bucketArn] }));
    // Audit bucket: the host writes a night's file once (Object Lock COMPLIANCE makes objects immutable) and reads earlier files, because
    // each file carries the hash of the one before it. ListBucket also turns S3's 403 for a file that does not exist into a 404.
    // No delete and no retention rights. The files hold nothing the worker cannot already read in audit_log.
    role.addToPolicy(new iam.PolicyStatement({ actions: ['s3:PutObject'], resources: [data.auditBucket.arnForObjects('*')] }));
    role.addToPolicy(new iam.PolicyStatement({ actions: ['s3:GetObject'], resources: [data.auditBucket.arnForObjects('audit/*')] }));
    role.addToPolicy(new iam.PolicyStatement({ actions: ['s3:ListBucket'], resources: [data.auditBucket.bucketArn] }));
    // Data key: only through S3, and only for the files and audit buckets (bucket keys: the context is the bucket ARN).
    // The same key protects the RDS secret, CloudTrail, EBS and backups; none of those are reachable this way.
    // Nothing else is needed from it: SSM SecureStrings use the aws/ssm key, and EBS attachment is done by EC2 at launch.
    role.addToPolicy(new iam.PolicyStatement({
      actions: ['kms:Decrypt', 'kms:GenerateDataKey*'],
      resources: [data.dataKey.keyArn],
      conditions: {
        StringEquals: { 'kms:ViaService': `s3.${this.region}.amazonaws.com` },
        StringLike: {
          'kms:EncryptionContext:aws:s3:arn': [
            data.filesBucket.bucketArn, `${data.filesBucket.bucketArn}/*`,
            data.auditBucket.bucketArn, `${data.auditBucket.bucketArn}/*`,
          ],
        },
      },
    }));
    // ID-number key: the API calls KMS directly (envelope encryption of national IDs).
    role.addToPolicy(new iam.PolicyStatement({
      actions: ['kms:Encrypt', 'kms:Decrypt', 'kms:GenerateDataKey*', 'kms:DescribeKey'],
      resources: [data.idNumberKey.keyArn],
    }));
    // Messaging secrets: the host writes the Twilio and Turnstile SecureStrings itself (settings screens), under a key that
    // can be used for nothing else. Reading them back (GetParameter WithDecryption, by version too) is covered by the
    // /bms/* read statement above plus Decrypt on this key. Paths are the only write scope: no other /bms/* parameter.
    const messagingParams = ['twilio', 'turnstile'].map((p) => `arn:${this.partition}:ssm:${this.region}:${this.account}:parameter${SSM_PREFIX}/${p}/*`);
    this.messagingKey = new kms.Key(this, 'MessagingKey', {
      alias: `alias/bms-${props.config.envName}-messaging`,
      description: 'BMS messaging secrets: Twilio and Turnstile SSM SecureStrings',
      enableKeyRotation: true,
      removalPolicy: removal,
      pendingWindow: staging ? Duration.days(7) : undefined,
    });
    // Beyond the identity policy below, the key itself refuses Encrypt/Decrypt from anyone unless SSM names one of those
    // parameters in the encryption context (account-root delegation stays for administration; a Deny cannot be bypassed).
    this.messagingKey.addToResourcePolicy(new iam.PolicyStatement({
      effect: iam.Effect.DENY,
      principals: [new iam.AnyPrincipal()],
      actions: ['kms:Encrypt', 'kms:Decrypt'],
      resources: ['*'],
      conditions: { StringNotLike: { 'kms:EncryptionContext:PARAMETER_ARN': messagingParams } },
    }));
    // Not secret: render-env.sh reads it into MESSAGING_KEY_ALIAS of the API and the worker (the settings screens write secrets under this key).
    new ssm.StringParameter(this, 'MessagingKeyAliasParam', { parameterName: `${SSM_PREFIX}/messaging-key-alias`, stringValue: `alias/bms-${props.config.envName}-messaging` });
    role.addToPolicy(new iam.PolicyStatement({ actions: ['ssm:PutParameter'], resources: messagingParams }));
    role.addToPolicy(new iam.PolicyStatement({
      actions: ['kms:Encrypt', 'kms:Decrypt'],
      resources: [this.messagingKey.keyArn],
      conditions: { StringLike: { 'kms:EncryptionContext:PARAMETER_ARN': messagingParams } },
    }));
    // DescribeKey carries no encryption context, so it cannot take the condition above.
    role.addToPolicy(new iam.PolicyStatement({ actions: ['kms:DescribeKey'], resources: [this.messagingKey.keyArn] }));
    // Cognito user admin (create, look up, roll back) is granted by the identity stack, on its pool, to this role:
    // identity already depends on compute (through edge), so the reference runs that way and there is no cycle.
    // Deliberately no access to the RDS master secret: db-bootstrap.sql runs from the deploy pipeline/operator role, not the host.

    const userData = ec2.UserData.forLinux();
    userData.addCommands(
      'set -euxo pipefail',
      '# 2 GB swap (t4g.small has 2 GB RAM)',
      'fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile',
      "echo '/swapfile none swap sw 0 0' >> /etc/fstab",
      'dnf install -y docker amazon-cloudwatch-agent',
      'systemctl enable --now docker',
      'mkdir -p /usr/local/lib/docker/cli-plugins',
      // Pinned version + sha256 (set -e: a mismatch aborts provisioning and the plugin is never made executable).
      `curl -fsSL https://github.com/docker/compose/releases/download/${COMPOSE_VERSION}/docker-compose-linux-aarch64 -o /tmp/docker-compose`,
      `echo "${COMPOSE_SHA256}  /tmp/docker-compose" | sha256sum -c -`,
      'install -m 0755 /tmp/docker-compose /usr/local/lib/docker/cli-plugins/docker-compose',
      'mkdir -p /opt/bms /opt/bms/tls && chmod 700 /opt/bms/tls',
      `cat > /opt/cw-agent.json <<'EOF'\n${CW_AGENT_CONFIG(this.systemLogGroup.logGroupName)}\nEOF`,
      '/opt/aws/amazon-cloudwatch-agent/bin/amazon-cloudwatch-agent-ctl -a fetch-config -m ec2 -s -c file:/opt/cw-agent.json',
    );

    this.instance = new ec2.Instance(this, 'Host', {
      vpc: network.vpc,
      vpcSubnets: { subnetType: ec2.SubnetType.PUBLIC },
      instanceType: ec2.InstanceType.of(ec2.InstanceClass.T4G, ec2.InstanceSize.SMALL),
      machineImage: props.config.hostAmiId
        // Prod: stated in the operator's settings file. To update the OS image deliberately, change it there and deploy.
        ? ec2.MachineImage.genericLinux({ [this.region]: props.config.hostAmiId })
        : ec2.MachineImage.latestAmazonLinux2023({
          cpuType: ec2.AmazonLinuxCpuType.ARM_64,
          // Pinned in cdk.context.json: a new AMI release would otherwise replace the host (new instance ID) on any
          // infra deploy. To update the OS image deliberately: `cdk context --reset <key>`, then deploy.
          cachedInContext: true,
        }),
      securityGroup: network.hostSg,
      role,
      // No key pair and port 22 closed: access is SSM Session Manager only.
      requireImdsv2: true,
      associatePublicIpAddress: true,
      userData,
      blockDevices: [{
        deviceName: '/dev/xvda',
        volume: ec2.BlockDeviceVolume.ebs(30, { encrypted: true, kmsKey: data.dataKey, volumeType: ec2.EbsDeviceVolumeType.GP3 }),
      }],
    });
    Tags.of(this.instance).add('bms:patch-group', props.config.envName);
    // Point the origin domain's A record at this address.
    const eip = new ec2.CfnEIP(this, 'HostEip', { domain: 'vpc' });
    new ec2.CfnEIPAssociation(this, 'HostEipAssoc', { allocationId: eip.attrAllocationId, instanceId: this.instance.instanceId });
    this.publicIp = eip.attrPublicIp;
    new CfnOutput(this, 'HostPublicIp', { value: this.publicIp });
    new CfnOutput(this, 'HostPublicDnsName', { value: ec2PublicDnsName(this.publicIp, props.config) });
    // Exported unconditionally: the edge stack imports it only in http mode, and an export that disappeared when
    // switching to https would be blocked by CloudFormation ("export in use") while edge still imports it.
    this.exportValue(this.publicIp);

    new CfnOutput(this, 'HostInstanceId', { value: this.instance.instanceId });
    if (props.config.envName === 'staging') this.addRdsRestop(data);

    new ssm.CfnAssociation(this, 'PatchBaseline', {
      associationName: 'bms-patch-baseline',
      name: 'AWS-RunPatchBaseline',
      scheduleExpression: 'cron(0 4 ? * SUN *)',
      parameters: { Operation: ['Install'], RebootOption: ['RebootIfNeeded'] },
      targets: [{ key: 'tag:bms:patch-group', values: [props.config.envName] }],
    });
  }

  /**
   * Staging housekeeping: a stopped RDS instance restarts itself after 7 days. Daily, stop it again if the host is
   * stopped (staging-stop.sh state). Infra-only EventBridge rule + small Lambda (free tier); never for app jobs.
   */
  private addRdsRestop(data: DataStack): void {
    const logGroup = new logs.LogGroup(this, 'RdsRestopLogs', {
      retention: logs.RetentionDays.ONE_MONTH,
      removalPolicy: RemovalPolicy.DESTROY,
    });
    const fn = new lambda.Function(this, 'RdsRestop', {
      runtime: lambda.Runtime.NODEJS_24_X,
      logGroup,
      handler: 'index.handler',
      timeout: Duration.seconds(30),
      environment: { INSTANCE_ID: this.instance.instanceId, DB_ID: data.db.instanceIdentifier },
      code: lambda.Code.fromInline(`
const { EC2Client, DescribeInstancesCommand } = require('@aws-sdk/client-ec2');
const { RDSClient, DescribeDBInstancesCommand, StopDBInstanceCommand } = require('@aws-sdk/client-rds');
exports.handler = async () => {
  const ec2 = new EC2Client({}), rds = new RDSClient({});
  const r = await ec2.send(new DescribeInstancesCommand({ InstanceIds: [process.env.INSTANCE_ID] }));
  const host = r.Reservations?.[0]?.Instances?.[0]?.State?.Name;
  const d = await rds.send(new DescribeDBInstancesCommand({ DBInstanceIdentifier: process.env.DB_ID }));
  const db = d.DBInstances?.[0]?.DBInstanceStatus;
  console.log(JSON.stringify({ host, db }));
  if (host === 'stopped' && db === 'available') {
    await rds.send(new StopDBInstanceCommand({ DBInstanceIdentifier: process.env.DB_ID }));
    return 'stopped-db';
  }
  return 'no-op';
};`),
    });
    fn.addToRolePolicy(new iam.PolicyStatement({ actions: ['ec2:DescribeInstances'], resources: ['*'] })); // no resource-level support
    fn.addToRolePolicy(new iam.PolicyStatement({ actions: ['rds:DescribeDBInstances', 'rds:StopDBInstance'], resources: [data.db.instanceArn] }));
    new events.Rule(this, 'RdsRestopDaily', {
      schedule: events.Schedule.cron({ minute: '0', hour: '5' }),
      targets: [new targets.LambdaFunction(fn)],
    });
  }
}
