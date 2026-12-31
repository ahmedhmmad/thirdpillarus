import { CfnOutput, Duration, RemovalPolicy, Stack, StackProps } from 'aws-cdk-lib';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as guardduty from 'aws-cdk-lib/aws-guardduty';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as kms from 'aws-cdk-lib/aws-kms';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as rds from 'aws-cdk-lib/aws-rds';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as ssm from 'aws-cdk-lib/aws-ssm';
import { Construct } from 'constructs';
import { SSM_PREFIX, type BmsConfig } from './config';

export interface DataStackProps extends StackProps {
  config: BmsConfig;
  vpc: ec2.IVpc;
  dbSg: ec2.ISecurityGroup;
}

export class DataStack extends Stack {
  /** One key for data at rest: RDS storage + secret, S3 buckets, EBS, the primary backup vault and CloudTrail. */
  readonly dataKey: kms.Key;
  /** Envelope-encryption key for national ID numbers. Separate so access is auditable on its own. */
  readonly idNumberKey: kms.Key;
  readonly db: rds.DatabaseInstance;
  readonly filesBucket: s3.Bucket;
  readonly auditBucket: s3.Bucket;

  constructor(scope: Construct, id: string, props: DataStackProps) {
    super(scope, id, props);
    const { config } = props;
    const staging = config.envName === 'staging';
    // Staging must be deletable at any time; prod keeps everything.
    const removal = staging ? RemovalPolicy.DESTROY : RemovalPolicy.RETAIN;
    const key = (name: string, description: string) =>
      new kms.Key(this, name, { description, enableKeyRotation: true, removalPolicy: removal, pendingWindow: staging ? Duration.days(7) : undefined });
    // 2 keys here (+ the DR key in the second region) = 3 per env. Merging replaced 4 earlier keys: safe only because nothing
    // had been deployed yet; on a live stack it would re-encrypt/replace RDS, buckets and volumes.
    this.dataKey = key('DataKey', 'BMS data at rest: RDS, secrets, S3, EBS, backup vault, CloudTrail');
    this.idNumberKey = key('IdNumberKey', 'BMS ID-number envelope encryption');
    addDataKeyServicePolicies(this, this.dataKey, config);
    // Not secret: the API reads it into ID_NUMBER_KEY_ID (infra/scripts/render-env.sh).
    new ssm.StringParameter(this, 'IdNumberKeyIdParam', { parameterName: `${SSM_PREFIX}/id-number-key-id`, stringValue: this.idNumberKey.keyArn });

    const params = new rds.ParameterGroup(this, 'Pg', {
      engine: rds.DatabaseInstanceEngine.postgres({ version: rds.PostgresEngineVersion.VER_16 }),
      parameters: { shared_preload_libraries: 'pg_stat_statements', 'pg_stat_statements.track': 'all' },
    });
    this.db = new rds.DatabaseInstance(this, 'Db', {
      engine: rds.DatabaseInstanceEngine.postgres({ version: rds.PostgresEngineVersion.VER_16 }),
      instanceType: ec2.InstanceType.of(ec2.InstanceClass.T4G, ec2.InstanceSize.MICRO),
      vpc: props.vpc,
      vpcSubnets: { subnetType: ec2.SubnetType.PRIVATE_ISOLATED },
      securityGroups: [props.dbSg],
      multiAz: false,
      allocatedStorage: 20,
      storageEncrypted: true,
      storageEncryptionKey: this.dataKey,
      databaseName: 'bms',
      // Master credentials live in Secrets Manager (KMS: rds key). Used only by the one-off
      // infra/scripts/db-bootstrap.sql run; the app uses the bms_* login users.
      credentials: rds.Credentials.fromGeneratedSecret('bms_master', { encryptionKey: this.dataKey }),
      parameterGroup: params,
      // Staging: 1 day of point-in-time recovery (cost); prod 14.
      backupRetention: Duration.days(staging ? 1 : 14),
      deletionProtection: config.envName === 'prod',
      removalPolicy: removal,
      enablePerformanceInsights: false,
      cloudwatchLogsExports: ['postgresql'],
      // a refused statement can carry a family's data into the log
      cloudwatchLogsRetention: logs.RetentionDays.THREE_MONTHS,
      autoMinorVersionUpgrade: true,
    });

    const bucket = (name: string, extra: Partial<s3.BucketProps> = {}) =>
      new s3.Bucket(this, name, {
        encryption: s3.BucketEncryption.KMS,
        encryptionKey: this.dataKey,
        bucketKeyEnabled: true,
        blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
        enforceSSL: true,
        // Staging: CloudFormation deletes the bucket only once it is empty (see first-deploy.md, Deleting staging).
        removalPolicy: removal,
        ...extra,
      });
    // Browsers PUT straight to presigned URLs, so the bucket answers CORS for the web app's origin: the custom app domain
    // when configured, otherwise any CloudFront domain (the distribution lives in a later stack, so its name is not known here).
    const webOrigins = config.appDomain
      ? [config.appDomain, ...(config.previousAppDomain ? [config.previousAppDomain] : [])].map((d) => `https://${d}`)
      : ['https://*.cloudfront.net'];
    this.filesBucket = bucket('FilesBucket', {
      versioned: true,
      // PDF exports live under exports/ only for the download window: the object goes after 7 days, and the noncurrent
      // versions that versioning keeps behind it (a retried job rewrites the same key) after 1 day.
      // Everywhere: a deleted file (a family's data deleted, a photo replaced) is gone for good after 35 days, like the backups.
      lifecycleRules: [
        { id: 'exports-expiry', prefix: 'exports/', expiration: Duration.days(7), noncurrentVersionExpiration: Duration.days(1) },
        { id: 'deleted-files', noncurrentVersionExpiration: Duration.days(35), expiredObjectDeleteMarker: true },
      ],
      cors: [{ allowedMethods: [s3.HttpMethods.PUT, s3.HttpMethods.GET], allowedOrigins: webOrigins, allowedHeaders: ['content-type', 'content-length'], exposedHeaders: ['ETag'], maxAge: 300 }],
    });
    // Not secret: the API reads it into FILES_BUCKET (infra/scripts/render-env.sh) to presign document uploads and downloads.
    new ssm.StringParameter(this, 'FilesBucketParam', { parameterName: `${SSM_PREFIX}/files-bucket`, stringValue: this.filesBucket.bucketName });
    this.auditBucket = bucket('AuditBucket', {
      versioned: true,
      objectLockEnabled: true,
      // Prod: compliance for 7 years. Staging: governance for 1 day, so staging data can be removed at any time.
      objectLockDefaultRetention: staging
        ? s3.ObjectLockRetention.governance(Duration.days(1))
        : s3.ObjectLockRetention.compliance(Duration.days(365 * 7)),
    });
    // Value for SSM /bms/audit-bucket (worker AUDIT_BUCKET).
    new CfnOutput(this, 'AuditBucketName', { value: this.auditBucket.bucketName });
    // Used by infra/scripts/staging-{stop,start}.sh.
    new CfnOutput(this, 'DbInstanceId', { value: this.db.instanceIdentifier });

    if (config.enableMalwareProtection) {
      const role = new iam.Role(this, 'MalwareProtectionRole', {
        assumedBy: new iam.ServicePrincipal('malware-protection-plan.guardduty.amazonaws.com'),
      });
      this.filesBucket.grantRead(role);
      role.addToPolicy(new iam.PolicyStatement({
        actions: ['s3:PutObjectTagging', 's3:GetObjectTagging', 's3:PutObjectVersionTagging', 's3:GetObjectVersionTagging'],
        resources: [this.filesBucket.arnForObjects('*')],
      }));
      role.addToPolicy(new iam.PolicyStatement({
        actions: ['events:PutRule', 'events:DeleteRule', 'events:PutTargets', 'events:RemoveTargets', 'events:DescribeRule', 'events:ListTargetsByRule'],
        resources: [`arn:${this.partition}:events:${this.region}:${this.account}:rule/DO-NOT-DELETE-AmazonGuardDutyMalwareProtectionS3*`],
      }));
      role.addToPolicy(new iam.PolicyStatement({ actions: ['kms:GenerateDataKey', 'kms:Decrypt'], resources: [this.dataKey.keyArn] }));
      // GuardDuty turns on the bucket's EventBridge notifications and writes one test object (GuardDuty user guide, IAM role policy).
      role.addToPolicy(new iam.PolicyStatement({ actions: ['s3:PutBucketNotification', 's3:GetBucketNotification'], resources: [this.filesBucket.bucketArn] }));
      role.addToPolicy(new iam.PolicyStatement({ actions: ['s3:PutObject'], resources: [this.filesBucket.arnForObjects('malware-protection-resource-validation-object')] }));
      const plan = new guardduty.CfnMalwareProtectionPlan(this, 'FilesMalwareProtection', {
        role: role.roleArn,
        protectedResource: { s3Bucket: { bucketName: this.filesBucket.bucketName } },
        actions: { tagging: { status: 'ENABLED' } },
      });
      plan.node.addDependency(role); // with its policy: GuardDuty checks the permissions while it creates the plan
      // The scan only tags a file. This is what stops an infected one from being opened, by anybody.
      this.filesBucket.addToResourcePolicy(new iam.PolicyStatement({
        sid: 'DenyInfectedFiles',
        effect: iam.Effect.DENY,
        principals: [new iam.AnyPrincipal()],
        actions: ['s3:GetObject', 's3:GetObjectVersion'],
        resources: [this.filesBucket.arnForObjects('*')],
        conditions: { StringEquals: { 's3:ExistingObjectTag/GuardDutyMalwareScanStatus': 'THREATS_FOUND' } },
      }));
    }
  }
}

/** Service access to the merged data key. Account-root delegation (CDK default) covers IAM principals (EBS, RDS, Secrets). */
function addDataKeyServicePolicies(stack: Stack, key: kms.Key, config: BmsConfig): void {
  const account = stack.account;
  const sourceAccount = { 'aws:SourceAccount': account };
  // CloudFront OAC reads the web bucket (edge stack). SourceArn is not used: the distribution lives in a later stack.
  key.addToResourcePolicy(new iam.PolicyStatement({
    sid: 'CloudFrontOacRead',
    actions: ['kms:Decrypt', 'kms:GenerateDataKey*'],
    resources: ['*'],
    principals: [new iam.ServicePrincipal('cloudfront.amazonaws.com')],
    conditions: {
      StringEquals: sourceAccount,
      ArnLike: { 'aws:SourceArn': `arn:${stack.partition}:cloudfront::${account}:distribution/*` },
    },
  }));
  // CloudTrail writes encrypted logs for this account's trails only.
  key.addToResourcePolicy(new iam.PolicyStatement({
    sid: 'CloudTrailEncrypt',
    actions: ['kms:GenerateDataKey*'],
    resources: ['*'],
    principals: [new iam.ServicePrincipal('cloudtrail.amazonaws.com')],
    conditions: {
      StringEquals: sourceAccount,
      StringLike: { 'kms:EncryptionContext:aws:cloudtrail:arn': `arn:${stack.partition}:cloudtrail:*:${account}:trail/*` },
    },
  }));
  key.addToResourcePolicy(new iam.PolicyStatement({
    sid: 'CloudTrailDescribe',
    actions: ['kms:DescribeKey'],
    resources: ['*'],
    principals: [new iam.ServicePrincipal('cloudtrail.amazonaws.com')],
    conditions: { StringEquals: sourceAccount },
  }));
  // CloudWatch Logs (log groups in this account and region, if encrypted with this key).
  key.addToResourcePolicy(new iam.PolicyStatement({
    sid: 'CloudWatchLogs',
    actions: ['kms:Encrypt*', 'kms:Decrypt*', 'kms:ReEncrypt*', 'kms:GenerateDataKey*', 'kms:Describe*'],
    resources: ['*'],
    principals: [new iam.ServicePrincipal(`logs.${stack.region}.amazonaws.com`)],
    conditions: { ArnLike: { 'kms:EncryptionContext:aws:logs:arn': `arn:${stack.partition}:logs:${stack.region}:${account}:log-group:*` } },
  }));
  // AWS Backup needs no statement of its own: its role in this account uses the key via the account-root delegation
  // (CDK's default key policy) plus the role's IAM policy.
  // Cross-account copy (prod, once the backup account exists): the destination account must read the source recovery point.
  if (config.crossAccountCopyVaultArn) {
    const destAccount = config.crossAccountCopyVaultArn.split(':')[4];
    // Only through AWS Backup or RDS (the RDS snapshot copy that AWS Backup performs), and only for principals in the
    // same Organization. The copy job runs as the destination account's AWS Backup role, so the principal stays the
    // account (role names there are chosen per job).
    key.addToResourcePolicy(new iam.PolicyStatement({
      sid: 'BackupAccountCopy',
      actions: ['kms:Decrypt', 'kms:DescribeKey', 'kms:CreateGrant', 'kms:ReEncrypt*', 'kms:GenerateDataKey*'],
      resources: ['*'],
      principals: [new iam.AccountPrincipal(destAccount)],
      conditions: {
        StringEquals: {
          'kms:ViaService': [`backup.${stack.region}.amazonaws.com`, `rds.${stack.region}.amazonaws.com`],
          ...(config.organizationId ? { 'aws:PrincipalOrgID': config.organizationId } : {}),
        },
      },
    }));
  }
}
