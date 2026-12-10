import { CfnOutput, Duration, RemovalPolicy, Stack, StackProps } from 'aws-cdk-lib';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as guardduty from 'aws-cdk-lib/aws-guardduty';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as kms from 'aws-cdk-lib/aws-kms';
import * as rds from 'aws-cdk-lib/aws-rds';
import * as s3 from 'aws-cdk-lib/aws-s3';
import { Construct } from 'constructs';
import type { BmsConfig } from './config';

export interface DataStackProps extends StackProps {
  config: BmsConfig;
  vpc: ec2.IVpc;
  dbSg: ec2.ISecurityGroup;
}

export class DataStack extends Stack {
  readonly rdsKey: kms.Key;
  readonly s3Key: kms.Key;
  readonly ebsKey: kms.Key;
  readonly backupKey: kms.Key;
  /** Envelope-encryption key for national ID numbers. Separate so access is auditable on its own. */
  readonly idNumberKey: kms.Key;
  readonly db: rds.DatabaseInstance;
  readonly filesBucket: s3.Bucket;
  readonly auditBucket: s3.Bucket;

  constructor(scope: Construct, id: string, props: DataStackProps) {
    super(scope, id, props);
    const { config } = props;
    const key = (name: string, description: string) =>
      new kms.Key(this, name, { description, enableKeyRotation: true, removalPolicy: RemovalPolicy.RETAIN });
    this.rdsKey = key('RdsKey', 'BMS RDS storage and secrets');
    this.s3Key = key('S3Key', 'BMS S3 buckets');
    this.ebsKey = key('EbsKey', 'BMS EBS volumes');
    this.backupKey = key('BackupKey', 'BMS AWS Backup vault');
    this.idNumberKey = key('IdNumberKey', 'BMS ID-number envelope encryption');

    // CloudFront (OAC) reads the web bucket (in the edge stack) which is encrypted with this key.
    this.s3Key.addToResourcePolicy(
      new iam.PolicyStatement({
        actions: ['kms:Decrypt', 'kms:GenerateDataKey*'],
        resources: ['*'],
        principals: [new iam.ServicePrincipal('cloudfront.amazonaws.com')],
        conditions: { StringEquals: { 'aws:SourceAccount': this.account } },
      }),
    );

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
      storageEncryptionKey: this.rdsKey,
      databaseName: 'bms',
      // Master credentials live in Secrets Manager (KMS: rds key). Used only by the one-off
      // infra/scripts/db-bootstrap.sql run; the app uses the bms_* login users.
      credentials: rds.Credentials.fromGeneratedSecret('bms_master', { encryptionKey: this.rdsKey }),
      parameterGroup: params,
      backupRetention: Duration.days(14),
      deletionProtection: config.envName === 'prod',
      removalPolicy: RemovalPolicy.RETAIN,
      enablePerformanceInsights: false,
      cloudwatchLogsExports: ['postgresql'],
      autoMinorVersionUpgrade: true,
    });

    const bucket = (name: string, extra: Partial<s3.BucketProps> = {}) =>
      new s3.Bucket(this, name, {
        encryption: s3.BucketEncryption.KMS,
        encryptionKey: this.s3Key,
        bucketKeyEnabled: true,
        blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
        enforceSSL: true,
        removalPolicy: RemovalPolicy.RETAIN,
        ...extra,
      });
    this.filesBucket = bucket('FilesBucket', { versioned: true });
    this.auditBucket = bucket('AuditBucket', {
      versioned: true,
      objectLockEnabled: true,
      objectLockDefaultRetention: s3.ObjectLockRetention.compliance(Duration.days(365 * 7)),
    });
    // Value for SSM /bms/audit-bucket (worker AUDIT_BUCKET).
    new CfnOutput(this, 'AuditBucketName', { value: this.auditBucket.bucketName });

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
      role.addToPolicy(new iam.PolicyStatement({ actions: ['kms:GenerateDataKey', 'kms:Decrypt'], resources: [this.s3Key.keyArn] }));
      new guardduty.CfnMalwareProtectionPlan(this, 'FilesMalwareProtection', {
        role: role.roleArn,
        protectedResource: { s3Bucket: { bucketName: this.filesBucket.bucketName } },
        actions: { tagging: { status: 'ENABLED' } },
      });
    }
  }
}
