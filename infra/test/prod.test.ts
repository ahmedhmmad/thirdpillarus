/* eslint-disable @typescript-eslint/no-explicit-any */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { App } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { describe, expect, it } from 'vitest';
import { buildApp } from '../lib/app';
import { configFromContext } from '../lib/cli-config';
import { FIELD_APP_ID } from '../lib/config';

const ACCOUNT = '222222222222';
/** What the operator's prod settings file holds (infra/prod.env.example), with example values. */
const PROD: Record<string, string> = {
  env: 'prod', account: ACCOUNT, region: 'us-east-1', originDomain: 'origin-prod.example.org', appDomain: 'app.example.org',
  appCertificateArn: `arn:aws:acm:us-east-1:${ACCOUNT}:certificate/app`, sesDomain: 'example.org', alertEmail: 'ops@example.org',
  githubRepo: 'owner@1/repo@2', hostAmiId: 'ami-0123456789abcdef0', cognitoDomainPrefix: 'example-bms',
};
const config = (over: Record<string, string> = {}) => {
  const c = { ...PROD, ...over };
  return configFromContext((k) => (c[k] === '' ? undefined : c[k]));
};
const build = (over: Record<string, string> = {}) => {
  const app = new App();
  const stacks = buildApp(config(over), app);
  return { app, stacks };
};

describe('first use of envName=prod with a real account', () => {
  const { app, stacks } = build();
  const assembly = app.synth();

  it('synthesizes every stack with no AWS lookup left (nothing depends on the operator\'s local cdk.context.json)', () => {
    expect(assembly.manifest.missing ?? []).toEqual([]);
    expect(assembly.stacks.map((s) => s.stackName).sort()).toEqual(
      ['backup', 'backup-dr', 'compute', 'data', 'deploy', 'edge', 'identity', 'monitoring', 'network'].map((n) => `bms-prod-${n}`),
    );
    const host = Object.values(Template.fromStack(stacks.compute).findResources('AWS::EC2::Instance'))[0] as any;
    expect(host.Properties.ImageId).toBe('ami-0123456789abcdef0');
  });

  it('carries nothing of staging: no staging name, no staging account, no staging-only relaxations', () => {
    for (const s of assembly.stacks) {
      const text = JSON.stringify(s.template);
      expect(text, s.stackName).not.toMatch(/staging/i);
      expect(text, s.stackName).not.toContain('479323463192');
      expect(text, s.stackName).not.toMatch(/GOVERNANCE/);
    }
    Template.fromStack(stacks.data).hasResourceProperties('AWS::RDS::DBInstance', { DeletionProtection: true, BackupRetentionPeriod: 14, StorageEncrypted: true, PubliclyAccessible: false });
    Template.fromStack(stacks.identity).hasResourceProperties('AWS::Cognito::UserPool', { DeletionProtection: 'ACTIVE' });
  });

  it('creates no paid extra unless asked: no WAF, no GuardDuty, no malware scan, no extra alarms', () => {
    const types = new Set(assembly.stacks.flatMap((s) => Object.values<any>(s.template.Resources ?? {}).map((r) => r.Type as string)));
    expect([...types].filter((x) => /WAFv2|GuardDuty/.test(x))).toEqual([]);
    Template.fromStack(stacks.monitoring).resourceCountIs('AWS::CloudWatch::Alarm', 10); // the free allowance of an account
    Template.fromStack(stacks.monitoring).resourceCountIs('AWS::Budgets::Budget', 1);
  });

  it('sends the alarms to the stated address', () => {
    Template.fromStack(stacks.monitoring).hasResourceProperties('AWS::SNS::Subscription', { Protocol: 'email', Endpoint: 'ops@example.org' });
  });
});

describe('a real prod account must state what has no safe default', () => {
  it.each([['appDomain', { appDomain: '', appCertificateArn: '' }], ['alertEmail', { alertEmail: '' }], ['githubRepo', { githubRepo: '' }], ['hostAmiId', { hostAmiId: '' }]] as const)(
    'refuses without %s, and says who adds it',
    (name, over) => {
      expect(() => build(over)).toThrow(new RegExp(`Production needs these settings.*${name}.*The operator adds them`));
    },
  );
  it('names everything missing at once', () => {
    expect(() => build({ alertEmail: '', githubRepo: '', hostAmiId: '' })).toThrow(/alertEmail, githubRepo, hostAmiId/);
  });
  it('refuses a malformed image id', () => {
    expect(() => build({ hostAmiId: 'latest' })).toThrow(/hostAmiId must look like/);
  });
  it('switches written in another way are refused instead of silently staying off', () => {
    for (const k of ['enableMalwareProtection', 'enableGuardDuty', 'extraAlarms']) expect(() => config({ [k]: 'True' })).toThrow(new RegExp(`-c ${k} must be true or false`));
  });
  it('staging still deploys single stacks without them', () => {
    expect(() => buildApp(configFromContext((k) => ({ env: 'staging', account: '333333333333', region: 'eu-central-1', originProtocol: 'http' })[k]))).not.toThrow();
  });
});

describe('optional extras', () => {
  it('extraAlarms adds the CloudFront failure rate and the free database storage', () => {
    const m = Template.fromStack(build({ extraAlarms: 'true' }).stacks.monitoring);
    m.resourceCountIs('AWS::CloudWatch::Alarm', 12);
    m.hasResourceProperties('AWS::CloudWatch::Alarm', { Namespace: 'AWS/CloudFront', MetricName: '5xxErrorRate', AlarmActions: Match.anyValue() });
    m.hasResourceProperties('AWS::CloudWatch::Alarm', { Namespace: 'AWS/RDS', MetricName: 'FreeStorageSpace', ComparisonOperator: 'LessThanThreshold' });
  });
  it('enableMalwareProtection scans uploads and refuses to serve an infected file', () => {
    const d = Template.fromStack(build({ enableMalwareProtection: 'true' }).stacks.data);
    d.resourceCountIs('AWS::GuardDuty::MalwareProtectionPlan', 1);
    d.hasResourceProperties('AWS::S3::BucketPolicy', {
      PolicyDocument: { Statement: Match.arrayWith([Match.objectLike({ Sid: 'DenyInfectedFiles', Effect: 'Deny', Condition: { StringEquals: { 's3:ExistingObjectTag/GuardDutyMalwareScanStatus': 'THREATS_FOUND' } } })]) },
    });
  });
  it('the scan role has what GuardDuty checks when the plan is created, and has it before that', () => {
    const d = Template.fromStack(build({ enableMalwareProtection: 'true' }).stacks.data);
    const [policyId, policy] = Object.entries(d.findResources('AWS::IAM::Policy')).find(([id]) => id.startsWith('MalwareProtectionRole'))! as [string, any];
    const actions = policy.Properties.PolicyDocument.Statement.flatMap((s: any) => s.Action);
    // The policy template of the GuardDuty user guide (Malware Protection for S3, IAM role policy).
    for (const a of ['s3:PutBucketNotification', 's3:GetBucketNotification', 's3:PutObject', 's3:PutObjectTagging', 'events:PutRule', 'kms:Decrypt']) expect(actions).toContain(a);
    const put = policy.Properties.PolicyDocument.Statement.find((s: any) => [s.Action].flat().includes('s3:PutObject'));
    expect(JSON.stringify(put.Resource)).toContain('/malware-protection-resource-validation-object');
    const plan = Object.values(d.findResources('AWS::GuardDuty::MalwareProtectionPlan'))[0] as any;
    expect(plan.DependsOn).toContain(policyId);
  });
});

describe('moving an environment to another app address', () => {
  const { stacks } = build({ env: 'staging', appDomain: 'new.example.org', previousAppDomain: 'old.example.org' });
  it('serves, signs in and uploads on both names while the move lasts', () => {
    Template.fromStack(stacks.edge).hasResourceProperties('AWS::CloudFront::Distribution', { DistributionConfig: Match.objectLike({ Aliases: ['new.example.org', 'old.example.org'] }) });
    const both = ['https://new.example.org/login', 'https://old.example.org/login'];
    Template.fromStack(stacks.identity).hasResourceProperties('AWS::Cognito::UserPoolClient', { CallbackURLs: both, LogoutURLs: both });
    Template.fromStack(stacks.data).hasResourceProperties('AWS::S3::Bucket', {
      CorsConfiguration: { CorsRules: [Match.objectLike({ AllowedOrigins: ['https://new.example.org', 'https://old.example.org'] })] },
    });
  });
  it('invites people to the new name only', () => {
    const pool = Object.values(Template.fromStack(stacks.identity).findResources('AWS::Cognito::UserPool'))[0] as any;
    expect(JSON.stringify(pool.Properties.AdminCreateUserConfig)).toContain('new.example.org');
    expect(JSON.stringify(pool.Properties.AdminCreateUserConfig)).not.toContain('old.example.org');
  });
  it('needs the new name', () => {
    expect(() => buildApp(configFromContext((k) => ({ env: 'staging', originProtocol: 'http', previousAppDomain: 'old.example.org' })[k]))).toThrow(/previousAppDomain requires appDomain/);
  });
});

describe('origin certificate renewal role (prod)', () => {
  const d = Template.fromStack(build().stacks.deploy);
  const statements = (roleName: string) => {
    const [id] = Object.entries(d.findResources('AWS::IAM::Role', { Properties: { RoleName: roleName } }))[0]!;
    return (Object.values(d.findResources('AWS::IAM::Policy')) as any[]).filter((p) => p.Properties.Roles.some((r: any) => r.Ref === id)).flatMap((p) => p.Properties.PolicyDocument.Statement as any[]);
  };
  it('trusts only the prod-cert environment', () => {
    const role = Object.values(d.findResources('AWS::IAM::Role', { Properties: { RoleName: 'bms-prod-github-cert' } }))[0] as any;
    expect(role.Properties.AssumeRolePolicyDocument.Statement).toHaveLength(1);
    expect(role.Properties.AssumeRolePolicyDocument.Statement[0].Condition.StringEquals['token.actions.githubusercontent.com:sub']).toBe('repo:owner@1/repo@2:environment:prod-cert');
  });
  it('can only handle the certificate: no shell command, no images, no web files, no database', () => {
    const st = statements('bms-prod-github-cert');
    expect(st.flatMap((s) => [s.Action].flat()).sort()).toEqual(['ssm:GetCommandInvocation', 'ssm:GetParameter', 'ssm:PutParameter', 'ssm:SendCommand']);
    expect(JSON.stringify(st)).not.toContain('AWS-RunShellScript');
    const put = st.find((s) => s.Action === 'ssm:PutParameter');
    expect(JSON.stringify(put.Resource).match(/parameter\/bms\/[a-z/-]+/g)).toEqual(['parameter/bms/origin-tls/cert', 'parameter/bms/origin-tls/key']);
  });
  it('the command it may run is fixed and takes no parameters', () => {
    const doc = Object.values(d.findResources('AWS::SSM::Document'))[0] as any;
    expect(doc.Properties.Content.parameters).toBeUndefined();
    expect(JSON.stringify(doc.Properties.Content)).toContain('deploy.sh tls-reload');
  });
  it('staging keeps one role', () => {
    const st = Template.fromStack(build({ env: 'staging' }).stacks.deploy);
    st.resourceCountIs('AWS::SSM::Document', 0);
    expect(Object.keys(st.findResources('AWS::IAM::Role', { Properties: { RoleName: 'bms-staging-github-cert' } }))).toEqual([]);
  });
});

describe('field app identity', () => {
  it('Cognito accepts only the redirect of the app built for that environment', () => {
    for (const env of ['staging', 'prod'] as const) {
      const clients = Object.values(Template.fromStack(build({ env }).stacks.identity).findResources('AWS::Cognito::UserPoolClient')) as any[];
      const field = clients.map((c) => c.Properties.CallbackURLs).filter((u) => !u[0].startsWith('https://'));
      expect(field).toEqual([[`${FIELD_APP_ID[env]}://auth`]]);
    }
    const gradle = readFileSync(join(__dirname, '../../apps/field/android/app/build.gradle.kts'), 'utf8');
    expect(gradle).toContain(`applicationId = "${FIELD_APP_ID.prod}"`);
    expect(gradle).toContain(`applicationIdSuffix = "${FIELD_APP_ID.staging.slice(FIELD_APP_ID.prod.length)}"`);
    expect(gradle).toContain(`manifestPlaceholders["appAuthRedirectScheme"] = "${FIELD_APP_ID.prod}"`);
  });
});
