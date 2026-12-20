import { CfnOutput, Duration, Stack, StackProps } from 'aws-cdk-lib';
import * as iam from 'aws-cdk-lib/aws-iam';
import { Construct } from 'constructs';
import type { BmsConfig } from './config';
import type { ComputeStack } from './compute-stack';
import type { DataStack } from './data-stack';
import type { EdgeStack } from './edge-stack';

export interface DeployStackProps extends StackProps {
  config: BmsConfig;
  compute: ComputeStack;
  edge: EdgeStack;
  data: DataStack;
}

/**
 * GitHub Actions deploy role, one per environment. Trust is the GitHub OIDC provider limited to
 * `repo:<owner>/<repo>:environment:<env>`: only jobs bound to that GitHub environment (where prod can require
 * reviewers) can assume it. Permissions are scoped to this environment's resources.
 * Also publishes the stack outputs the pipeline needs (set them as GitHub environment variables).
 * One OIDC provider exists per account: if staging and prod share an account, deploy one environment first and pass
 * `-c githubOidcProviderArn=<arn>` for the other.
 */
export class DeployStack extends Stack {
  readonly role: iam.Role;

  constructor(scope: Construct, id: string, props: DeployStackProps) {
    super(scope, id, props);
    const { config, compute, edge, data } = props;
    const repo = config.githubRepo ?? 'OWNER/REPO';

    const provider = config.githubOidcProviderArn
      ? iam.OpenIdConnectProvider.fromOpenIdConnectProviderArn(this, 'GithubOidc', config.githubOidcProviderArn)
      : new iam.OpenIdConnectProvider(this, 'GithubOidc', {
          url: 'https://token.actions.githubusercontent.com',
          clientIds: ['sts.amazonaws.com'],
        });

    this.role = new iam.Role(this, 'DeployRole', {
      roleName: `bms-${config.envName}-github-deploy`,
      // Short-lived credentials only: one-hour sessions (also the IAM default, stated explicitly).
      maxSessionDuration: Duration.hours(1),
      assumedBy: new iam.OpenIdConnectPrincipal(provider, {
        StringEquals: {
          'token.actions.githubusercontent.com:aud': 'sts.amazonaws.com',
          'token.actions.githubusercontent.com:sub': `repo:${repo}:environment:${config.envName}`,
        },
      }),
    });

    const instanceArn = `arn:${this.partition}:ec2:${this.region}:${this.account}:instance/${compute.instance.instanceId}`;
    const p = (s: iam.PolicyStatement) => this.role.addToPolicy(s);
    p(new iam.PolicyStatement({ actions: ['ecr:GetAuthorizationToken'], resources: ['*'] }));
    p(new iam.PolicyStatement({
      actions: [
        'ecr:BatchCheckLayerAvailability', 'ecr:InitiateLayerUpload', 'ecr:UploadLayerPart', 'ecr:CompleteLayerUpload',
        'ecr:PutImage', 'ecr:BatchGetImage', 'ecr:GetDownloadUrlForLayer',
        'ecr:DescribeImages', 'ecr:DescribeImageScanFindings',
      ],
      resources: [compute.apiRepo.repositoryArn, compute.workerRepo.repositoryArn],
    }));
    p(new iam.PolicyStatement({
      actions: ['ssm:SendCommand'],
      resources: [instanceArn, `arn:${this.partition}:ssm:${this.region}::document/AWS-RunShellScript`],
    }));
    // GetCommandInvocation does not support resource-level scoping.
    p(new iam.PolicyStatement({ actions: ['ssm:GetCommandInvocation'], resources: ['*'] }));
    p(new iam.PolicyStatement({ actions: ['s3:PutObject'], resources: [edge.webBucket.arnForObjects('*')] }));
    p(new iam.PolicyStatement({ actions: ['s3:ListBucket'], resources: [edge.webBucket.bucketArn] }));
    // The web bucket is encrypted with the data key: uploads need it, but only through S3 and only for this bucket
    // (bucket keys: the context is the bucket ARN). Decrypt covers multipart uploads.
    p(new iam.PolicyStatement({
      actions: ['kms:Decrypt', 'kms:GenerateDataKey*'],
      resources: [edge.webBucket.encryptionKey!.keyArn],
      conditions: {
        StringEquals: { 'kms:ViaService': `s3.${this.region}.amazonaws.com` },
        StringLike: { 'kms:EncryptionContext:aws:s3:arn': [edge.webBucket.bucketArn, `${edge.webBucket.bucketArn}/*`] },
      },
    }));
    // Origin certificate renewal (.github/workflows/renew-origin-cert.yml): reads the origin settings and the current
    // certificate, writes the new one. SecureStrings use the AWS-managed aws/ssm key, usable through SSM by this role.
    const param = (n: string) => `arn:${this.partition}:ssm:${this.region}:${this.account}:parameter/bms/${n}`;
    const tlsParams = [param('origin-tls/cert'), param('origin-tls/key')];
    p(new iam.PolicyStatement({
      actions: ['ssm:GetParameter'],
      resources: [...tlsParams, param('origin-protocol'), param('origin-domain'), param('app-base-url')],
    }));
    p(new iam.PolicyStatement({ actions: ['ssm:PutParameter'], resources: tlsParams }));
    p(new iam.PolicyStatement({
      actions: ['cloudfront:CreateInvalidation'],
      resources: [`arn:${this.partition}:cloudfront::${this.account}:distribution/${edge.distribution.distributionId}`],
    }));

    // Pre-migration snapshot (prod deploys): only snapshots named bms-<env>-pre-migrate-*, of this database only.
    const snapshots = `arn:${this.partition}:rds:${this.region}:${this.account}:snapshot:bms-${config.envName}-pre-migrate-*`;
    p(new iam.PolicyStatement({ actions: ['rds:CreateDBSnapshot'], resources: [data.db.instanceArn, snapshots] }));
    p(new iam.PolicyStatement({ actions: ['rds:DescribeDBSnapshots', 'rds:AddTagsToResource'], resources: [snapshots] }));

    new CfnOutput(this, 'DbInstanceId', { value: data.db.instanceIdentifier });
    new CfnOutput(this, 'ApiRepoUri', { value: compute.apiRepo.repositoryUri });
    new CfnOutput(this, 'WorkerRepoUri', { value: compute.workerRepo.repositoryUri });
    new CfnOutput(this, 'InstanceId', { value: compute.instance.instanceId });
    new CfnOutput(this, 'WebBucket', { value: edge.webBucket.bucketName });
    new CfnOutput(this, 'DistributionId', { value: edge.distribution.distributionId });
    new CfnOutput(this, 'DeployRoleArn', { value: this.role.roleArn });
  }
}
