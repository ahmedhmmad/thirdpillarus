/* eslint-disable @typescript-eslint/no-explicit-any */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect, beforeAll } from 'vitest';
import { Template, Match } from 'aws-cdk-lib/assertions';
import { buildApp, type BmsStacks } from '../lib/app';
import { configFromContext } from '../lib/cli-config';

let s: BmsStacks;
let t: Record<keyof BmsStacks, Template>;

beforeAll(() => {
  s = buildApp({
    envName: 'prod',
    account: '000000000000',
    originDomain: 'origin.example.org',
    alertEmail: 'ops@example.org',
    sesDomain: 'example.org',
    googleClientId: 'g-client',
    microsoftClientId: 'm-client',
    microsoftTenantId: 'tenant-id',
    appDomain: 'app.example.org',
    appCertificateArn: 'arn:aws:acm:us-east-1:000000000000:certificate/app',
  });
  t = Object.fromEntries(Object.entries(s).map(([k, v]) => [k, Template.fromStack(v)])) as typeof t;
});

const allTemplates = () => Object.values(t);

describe('PDF export storage and worker sizing', () => {
  it('files bucket expires exports/ after 7 days and their noncurrent versions after 1 day', () => {
    t.data.hasResourceProperties('AWS::S3::Bucket', {
      VersioningConfiguration: { Status: 'Enabled' },
      CorsConfiguration: Match.anyValue(),
      LifecycleConfiguration: {
        Rules: [
          Match.objectLike({ Status: 'Enabled', Prefix: 'exports/', ExpirationInDays: 7, NoncurrentVersionExpiration: { NoncurrentDays: 1 } }),
          // every deleted file, 35 days later
          { Id: 'deleted-files', Status: 'Enabled', NoncurrentVersionExpiration: { NoncurrentDays: 35 }, ExpiredObjectDeleteMarker: true },
        ],
      },
    });
  });

  it('the database log is kept 3 months', () => {
    t.data.hasResourceProperties('Custom::LogRetention', { RetentionInDays: 90 });
  });

  it('worker container has mem_limit 768m, shm_size 256m and an init process', () => {
    const compose = readFileSync(join(__dirname, '../compose/docker-compose.yml'), 'utf8');
    const worker = compose.slice(compose.indexOf('\n  worker:'), compose.indexOf('\n  caddy:') > 0 ? compose.indexOf('\n  # Origin proxy') : undefined);
    expect(worker).toMatch(/^\s+mem_limit: 768m$/m);
    expect(worker).toMatch(/^\s+shm_size: 256m$/m);
    expect(worker).toMatch(/^\s+init: true$/m); // reaps Chromium's orphaned helpers
  });

  it('worker runs Chromium under its own seccomp profile: Docker default plus clone/unshare, shipped by ssm-run.sh', () => {
    const compose = readFileSync(join(__dirname, '../compose/docker-compose.yml'), 'utf8');
    const worker = compose.slice(compose.indexOf('\n  worker:'), compose.indexOf('\n  # Origin proxy'));
    expect(worker).toMatch(/^\s+- seccomp=\/opt\/bms\/chromium-seccomp\.json$/m);
    const config = compose.split('\n').filter((l) => !l.trim().startsWith('#')).join('\n');
    expect(config).not.toMatch(/seccomp[=:]\s*unconfined/);
    const api = compose.slice(compose.indexOf('\n  api:'), compose.indexOf('\n  worker:'));
    expect(api).not.toMatch(/seccomp/); // only the worker runs Chromium

    const profile = JSON.parse(readFileSync(join(__dirname, '../compose/chromium-seccomp.json'), 'utf8'));
    expect(profile.defaultAction).toBe('SCMP_ACT_ERRNO'); // still deny-by-default, like Docker's
    expect(profile.archMap.map((a: { architecture: string }) => a.architecture)).toContain('SCMP_ARCH_AARCH64');
    const unconditional = profile.syscalls.filter((r: any) => r.action === 'SCMP_ACT_ALLOW' && !r.includes && !r.excludes && !r.args);
    const opened = unconditional.flatMap((r: any) => r.names as string[]);
    expect(opened).toEqual(expect.arrayContaining(['clone', 'unshare']));
    for (const risky of ['mount', 'setns', 'pivot_root', 'bpf', 'ptrace', 'kexec_load', 'init_module']) expect(opened).not.toContain(risky);

    expect(readFileSync(join(__dirname, '../scripts/ssm-run.sh'), 'utf8')).toMatch(/infra\/compose\/chromium-seccomp\.json/);
  });

  it('worker.env carries FILES_BUCKET', () => {
    expect(readFileSync(join(__dirname, '../scripts/render-env.sh'), 'utf8')).toMatch(/echo "FILES_BUCKET=\$FILES_BUCKET"/);
  });
});

describe('network', () => {
  it('EC2 SG has exactly one ingress: CloudFront prefix list on 443', () => {
    const sgs = t.network.findResources('AWS::EC2::SecurityGroup', {
      Properties: { GroupDescription: Match.stringLikeRegexp('BMS API host') },
    });
    const list = Object.values(sgs);
    expect(list).toHaveLength(1);
    const hostId = Object.keys(sgs)[0];
    expect((list[0] as { Properties: Record<string, unknown> }).Properties.SecurityGroupIngress).toBeUndefined();
    const rules = Object.values(t.network.findResources('AWS::EC2::SecurityGroupIngress')) as { Properties: Record<string, any> }[];
    const onHost = rules.filter((r) => r.Properties.GroupId?.['Fn::GetAtt']?.[0] === hostId);
    expect(onHost).toHaveLength(1);
    expect(onHost[0].Properties).toMatchObject({ IpProtocol: 'tcp', FromPort: 443, ToPort: 443, SourcePrefixListId: 'pl-3b927c52' });
  });

  it('no NatGateway resource', () => {
    for (const tpl of allTemplates()) tpl.resourceCountIs('AWS::EC2::NatGateway', 0);
  });
});

describe('data', () => {
  it('audit bucket ObjectLock COMPLIANCE', () => {
    t.data.hasResourceProperties('AWS::S3::Bucket', {
      ObjectLockEnabled: true,
      ObjectLockConfiguration: {
        ObjectLockEnabled: 'Enabled',
        Rule: { DefaultRetention: { Mode: 'COMPLIANCE', Days: 2555 } },
      },
    });
  });

  it('RDS engine version 16 and BackupRetentionPeriod 14', () => {
    t.data.hasResourceProperties('AWS::RDS::DBInstance', {
      Engine: 'postgres',
      EngineVersion: Match.stringLikeRegexp('^16'),
      DBInstanceClass: 'db.t4g.micro',
      AllocatedStorage: '20',
      MultiAZ: false,
      BackupRetentionPeriod: 14,
      StorageEncrypted: true,
    });
  });

  it('enables pg_stat_statements', () => {
    t.data.hasResourceProperties('AWS::RDS::DBParameterGroup', {
      Parameters: Match.objectLike({ shared_preload_libraries: 'pg_stat_statements' }),
    });
  });

  it('RDS, S3 and EBS use customer-managed KMS keys', () => {
    const keyRefs = (v: unknown) => JSON.stringify(v);
    const rds = Object.values(t.data.findResources('AWS::RDS::DBInstance'))[0] as { Properties: { KmsKeyId: unknown } };
    expect(keyRefs(rds.Properties.KmsKeyId)).toContain('Arn');
    for (const tpl of [t.data, t.edge]) {
      const buckets = Object.values(tpl.findResources('AWS::S3::Bucket')) as {
        Properties: { BucketEncryption: { ServerSideEncryptionConfiguration: { ServerSideEncryptionByDefault: { SSEAlgorithm: string } }[] } };
      }[];
      expect(buckets.length).toBeGreaterThan(0);
      for (const b of buckets) {
        expect(b.Properties.BucketEncryption.ServerSideEncryptionConfiguration[0].ServerSideEncryptionByDefault.SSEAlgorithm).toBe('aws:kms');
      }
    }
    t.compute.hasResourceProperties('AWS::EC2::Instance', {
      BlockDeviceMappings: Match.arrayWith([Match.objectLike({ Ebs: Match.objectLike({ Encrypted: true, KmsKeyId: Match.anyValue() }) })]),
    });
    t.data.resourceCountIs('AWS::KMS::Key', 2); // data, id-number (+ DR key in us-west-2)
    t.data.allResourcesProperties('AWS::KMS::Key', { EnableKeyRotation: true });
    t.data.hasResourceProperties('AWS::SSM::Parameter', { Name: '/bms/id-number-key-id', Type: 'String' });
    t.data.hasResourceProperties('AWS::SSM::Parameter', { Name: '/bms/files-bucket', Type: 'String' });
    t.data.resourceCountIs('AWS::SSM::Parameter', 2);
  });

  it('the files bucket answers CORS for the app origin only: PUT and GET, content-type and content-length', () => {
    const rule = { AllowedMethods: ['PUT', 'GET'], AllowedOrigins: ['https://app.example.org'], AllowedHeaders: ['content-type', 'content-length'] };
    const buckets = Object.values(t.data.findResources('AWS::S3::Bucket')) as any[];
    const withCors = buckets.filter((b) => b.Properties.CorsConfiguration);
    expect(withCors).toHaveLength(1); // only the files bucket
    expect(withCors[0].Properties.CorsConfiguration.CorsRules).toEqual([expect.objectContaining(rule)]);
    expect(JSON.stringify(withCors[0].Properties.CorsConfiguration)).not.toContain('"*"');
  });

  it('has an optional GuardDuty construct, off by default', () => {
    t.data.resourceCountIs('AWS::GuardDuty::MalwareProtectionPlan', 0);
    t.monitoring.resourceCountIs('AWS::GuardDuty::Detector', 0);
  });
});

describe('compute', () => {
  it('EC2 instance has no key pair and IMDSv2 is required', () => {
    const inst = Object.values(t.compute.findResources('AWS::EC2::Instance'));
    expect(inst).toHaveLength(1);
    const props = (inst[0] as { Properties: Record<string, unknown> }).Properties;
    expect(props.KeyName).toBeUndefined();
    expect(props.InstanceType).toBe('t4g.small');
    // CDK models requireImdsv2 as a launch template with HttpTokens required.
    t.compute.hasResourceProperties('AWS::EC2::LaunchTemplate', {
      LaunchTemplateData: Match.objectLike({ MetadataOptions: Match.objectLike({ HttpTokens: 'required' }) }),
    });
  });

  it('creates 2 GB swap, ECR scanning and a Patch Manager association', () => {
    expect(JSON.stringify(t.compute.toJSON())).toContain('fallocate -l 2G /swapfile');
    t.compute.hasResourceProperties('AWS::ECR::Repository', { ImageScanningConfiguration: { ScanOnPush: true } });
    t.compute.hasResourceProperties('AWS::SSM::Association', { Name: 'AWS-RunPatchBaseline' });
  });

  it('host role has no Cognito grant of its own and reads no deploy-time SSM parameter for it', () => {
    const stmts = Object.values(t.compute.findResources('AWS::IAM::Policy'))
      .flatMap((p: any) => [p.Properties.PolicyDocument.Statement].flat())
      .filter((x: any) => [x.Action].flat().some((a: string) => a.startsWith('cognito-idp:')));
    expect(stmts).toHaveLength(0);
    const params = Object.values(t.compute.toJSON().Parameters ?? {}) as any[];
    expect(params.some((p) => String(p.Default ?? '').includes('cognito'))).toBe(false);
    // compute never references identity (identity -> edge -> compute already; the other way would be a cycle)
    expect(JSON.stringify(t.compute.toJSON())).not.toContain('identity');
  });
});

describe('edge', () => {
  const dist = () => Object.values(t.edge.findResources('AWS::CloudFront::Distribution'))[0] as {
    Properties: { DistributionConfig: Record<string, any> };
  };

  it('routes /api/* and /hooks/* to the HTTPS origin with the origin secret header, uncached', () => {
    const cfg = dist().Properties.DistributionConfig;
    for (const p of ['/api/*', '/hooks/*']) {
      const b = cfg.CacheBehaviors.find((x: any) => x.PathPattern === p);
      expect(b).toBeDefined();
      expect(b.AllowedMethods).toHaveLength(7);
    }
    const ec2 = cfg.Origins.find((o: any) => o.DomainName === 'origin.example.org');
    expect(ec2.CustomOriginConfig.OriginProtocolPolicy).toBe('https-only');
    // The header is owned by the custom resource, never by CloudFormation (a re-applied value would undo rotation).
    expect(ec2.OriginCustomHeaders).toBeUndefined();
    t.edge.resourceCountIs('AWS::CloudFormation::CustomResource', 1);
    // The API behaviour forwards every viewer header except Host (Authorization, X-Device-Id and X-App-Version for the field app,
    // plus the web's own headers), all cookies and query strings, with caching off. The managed AllViewerExceptHostHeader policy.
    const apiB = cfg.CacheBehaviors.find((x: any) => x.PathPattern === '/api/*');
    expect(apiB.OriginRequestPolicyId).toBe('b689b0a8-53d0-40ab-baf2-68738e2966ac');
    expect(apiB.CachePolicyId).toBe('4135ea2d-6df8-44a3-9df3-4b5a84be39ad');
    expect(cfg.HttpVersion).toBe('http2and3');
    expect(JSON.stringify(cfg)).not.toContain('/health');
  });

  it('serves the SPA from S3 via OAC and does not rewrite API errors', () => {
    const cfg = dist().Properties.DistributionConfig;
    expect(cfg.CustomErrorResponses).toBeUndefined();
    expect(cfg.DefaultCacheBehavior.FunctionAssociations[0].EventType).toBe('viewer-request');
    t.edge.resourceCountIs('AWS::CloudFront::OriginAccessControl', 1);
    t.edge.hasResourceProperties('AWS::CloudFront::ResponseHeadersPolicy', {
      ResponseHeadersPolicyConfig: Match.objectLike({
        CustomHeadersConfig: { Items: [{ Header: 'Cache-Control', Value: 'public, max-age=31536000, immutable', Override: true }] },
      }),
    });
    t.edge.hasResourceProperties('AWS::CloudFront::ResponseHeadersPolicy', {
      ResponseHeadersPolicyConfig: Match.objectLike({
        CustomHeadersConfig: { Items: Match.arrayWith([{ Header: 'Cache-Control', Value: 'no-cache', Override: true }]) },
      }),
    });
  });

  it('answers on the app domain with its us-east-1 certificate (SNI, TLS 1.2+)', () => {
    const cfg = dist().Properties.DistributionConfig;
    expect(cfg.Aliases).toEqual(['app.example.org']);
    expect(cfg.ViewerCertificate).toEqual({
      AcmCertificateArn: 'arn:aws:acm:us-east-1:000000000000:certificate/app',
      MinimumProtocolVersion: 'TLSv1.2_2021',
      SslSupportMethod: 'sni-only',
    });
  });

  it('has no alias without an app domain, and the domain and certificate come together', () => {
    const base = { envName: 'staging' as const, account: '000000000000', originProtocol: 'http' as const, alertEmail: 'a@b.c' };
    const bare = Template.fromStack(buildApp(base).edge);
    const cfg = (Object.values(bare.findResources('AWS::CloudFront::Distribution'))[0] as any).Properties.DistributionConfig;
    expect(cfg.Aliases).toBeUndefined();
    expect(() => buildApp({ ...base, appDomain: 'app.example.org' })).toThrow(/appCertificateArn is required/);
    expect(() => buildApp({ ...base, appCertificateArn: 'arn:aws:acm:us-east-1:0:certificate/x' })).toThrow(/requires appDomain/);
    expect(() => buildApp({ ...base, appDomain: 'app.example.org', appCertificateArn: 'arn:aws:acm:eu-west-1:0:certificate/x' })).toThrow(/us-east-1/);
  });

  it('rotates the origin secret every 30 days with a scoped Lambda', () => {
    t.edge.hasResourceProperties('AWS::Events::Rule', { ScheduleExpression: 'rate(30 days)' });
    t.edge.hasResourceProperties('AWS::Lambda::Function', {
      Runtime: 'nodejs24.x',
      Environment: { Variables: Match.objectLike({ ORIGIN_SECRET_PARAM: '/bms/origin-secret', ORIGIN_DOMAIN: 'origin.example.org' }) },
    });
  });
});

describe('identity', () => {
  it('grants the API host role AdminCreateUser/AdminGetUser/AdminDeleteUser/AdminSetUserMFAPreference/AdminResetUserPassword/AdminUserGlobalSignOut on this user pool only', () => {
    const policies = Object.values(t.identity.findResources('AWS::IAM::Policy')) as any[];
    const stmts = policies.flatMap((p) => [p.Properties.PolicyDocument.Statement].flat().map((st: any) => ({ st, roles: p.Properties.Roles })))
      .filter(({ st }) => [st.Action].flat().some((a: string) => a.startsWith('cognito-idp:')));
    expect(stmts).toHaveLength(1);
    const { st, roles } = stmts[0]!;
    expect([...st.Action].sort()).toEqual(['cognito-idp:AdminCreateUser', 'cognito-idp:AdminDeleteUser', 'cognito-idp:AdminGetUser', 'cognito-idp:AdminResetUserPassword', 'cognito-idp:AdminSetUserMFAPreference', 'cognito-idp:AdminUserGlobalSignOut']);
    expect(st.Effect).toBe('Allow');
    const poolId = Object.keys(t.identity.findResources('AWS::Cognito::UserPool'))[0];
    expect(st.Resource).toEqual({ 'Fn::GetAtt': [poolId, 'Arn'] });
    // attached to the compute host role, imported from the compute stack
    expect(JSON.stringify(roles)).toContain('Fn::ImportValue');
    expect(JSON.stringify(roles)).toContain('compute');
  });

  it('lets the host role send email from this account’s own addresses, and nothing else in SES', () => {
    const stmts = (Object.values(t.identity.findResources('AWS::IAM::Policy')) as any[])
      .flatMap((p) => [p.Properties.PolicyDocument.Statement].flat().map((st: any) => ({ st, roles: p.Properties.Roles })))
      .filter(({ st }) => [st.Action].flat().some((a: string) => a.startsWith('ses:')));
    expect(stmts).toHaveLength(1);
    expect(stmts[0]!.st).toMatchObject({ Action: 'ses:SendEmail', Effect: 'Allow' });
    expect(JSON.stringify(stmts[0]!.st.Resource)).toContain(':identity/*');
    expect(JSON.stringify(stmts[0]!.roles)).toContain('compute');
  });

  it('Cognito MFA is OPTIONAL with TOTP only', () => {
    t.identity.hasResourceProperties('AWS::Cognito::UserPool', {
      MfaConfiguration: 'OPTIONAL',
      EnabledMfas: ['SOFTWARE_TOKEN_MFA'],
      AdminCreateUserConfig: { AllowAdminCreateUserOnly: true },
    });
  });

  it('the invitation (also sent by Resend invite) carries the temporary password and username placeholders, in English and Arabic', () => {
    t.identity.hasResourceProperties('AWS::Cognito::UserPool', {
      AdminCreateUserConfig: {
        InviteMessageTemplate: {
          EmailSubject: Match.stringLikeRegexp('BMS'),
          EmailMessage: Match.stringLikeRegexp('\\{####\\}[\\s\\S]*مرحباً|مرحباً[\\s\\S]*\\{####\\}'),
        },
      },
    });
    const pool = Object.values(t.identity.findResources('AWS::Cognito::UserPool'))[0] as any;
    const body = JSON.stringify(pool.Properties.AdminCreateUserConfig.InviteMessageTemplate.EmailMessage);
    // {username} is the internal id with the email alias: only as a reference, never as the sign-in name
    expect(body).toContain('Account reference: {username}');
    expect(body).toContain('مرجع الحساب: {username}');
    expect(body).not.toMatch(/your email \{username\}/);
    expect(body).toContain('with your email address and the temporary password {####}');
  });

  it('an email change takes effect only after the new address is verified', () => {
    t.identity.hasResourceProperties('AWS::Cognito::UserPool', {
      UserAttributeUpdateSettings: { AttributesRequireVerificationBeforeUpdate: ['email'] },
    });
  });

  it('web client allows the Cognito self-service scope alongside openid/email/profile', () => {
    t.identity.hasResourceProperties('AWS::Cognito::UserPoolClient', {
      AllowedOAuthScopes: Match.arrayWith(['openid', 'email', 'profile', 'aws.cognito.signin.user.admin']),
    });
  });

  it('app client is a public PKCE-capable code-flow client', () => {
    t.identity.hasResourceProperties('AWS::Cognito::UserPoolClient', {
      GenerateSecret: false,
      AllowedOAuthFlows: ['code'],
      CallbackURLs: ['https://app.example.org/login'],
    });
    t.identity.resourceCountIs('AWS::Cognito::UserPoolIdentityProvider', 2);
    const outs = Object.keys(t.identity.toJSON().Outputs);
    expect(outs).toEqual(expect.arrayContaining(['VITECOGNITOCLIENTID', 'VITECOGNITODOMAIN', 'VITECOGNITOUSERPOOLID', 'VITECOGNITOREGION']));
  });

  it('field client: public, code flow with PKCE, custom-scheme callback, same IdPs as the web client, own output', () => {
    const clients = Object.entries(t.identity.findResources('AWS::Cognito::UserPoolClient')) as [string, any][];
    expect(clients).toHaveLength(2);
    const field = clients.find(([, c]) => (c.Properties.CallbackURLs as string[]).includes('us.thirdpillar.field://auth'));
    const web = clients.find(([, c]) => (c.Properties.CallbackURLs as string[]).includes('https://app.example.org/login'));
    expect(field).toBeDefined();
    const fp = field![1].Properties;
    expect(fp.GenerateSecret).toBeFalsy();
    expect(fp.AllowedOAuthFlows).toEqual(['code']);
    expect([...fp.AllowedOAuthScopes].sort()).toEqual(['email', 'openid', 'profile']);
    expect(fp.CallbackURLs).toEqual(['us.thirdpillar.field://auth']);
    expect(fp.LogoutURLs).toEqual(['us.thirdpillar.field://auth']);
    expect(fp.SupportedIdentityProviders).toEqual(web![1].Properties.SupportedIdentityProviders);
    expect(Object.keys(t.identity.toJSON().Outputs)).toContain('FieldClientId');
  });

  it('field client id is published to SSM for the API (COGNITO_FIELD_CLIENT_ID), next to the web client\'s', () => {
    const params = Object.values(t.identity.toJSON().Resources as Record<string, any>).filter((r) => r.Type === 'AWS::SSM::Parameter' && r.Properties.Name === '/bms/cognito/field-client-id');
    expect(params).toHaveLength(1);
    expect(params[0].Properties.Type).toBe('String');
    expect(JSON.stringify(params[0].Properties.Value)).toContain('FieldClient');
  });

  it('field app min version parameter is created with 0.0.0; the signing key is never created by CDK', () => {
    t.identity.hasResourceProperties('AWS::SSM::Parameter', { Name: '/bms/field-app-min-version', Type: 'String', Value: '0.0.0' });
    for (const tpl of [t.identity, t.data, t.compute]) {
      expect(JSON.stringify(tpl.toJSON())).not.toContain('field-signing-key');
    }
  });

  it('IdPs are skipped when client ids are absent', () => {
    const bare = buildApp({ envName: 'staging', account: '000000000000', originDomain: 'o.example.org', alertEmail: 'a@b.c', sesDomain: 'example.org' });
    Template.fromStack(bare.identity).resourceCountIs('AWS::Cognito::UserPoolIdentityProvider', 0);
  });

  it('hosted UI domain uses the newer managed login and keeps its output', () => {
    t.identity.hasResourceProperties('AWS::Cognito::UserPoolDomain', { ManagedLoginVersion: 2 });
    expect(Object.keys(t.identity.toJSON().Outputs)).toContain('VITECOGNITODOMAIN');
  });

  it('brands the managed login for the field app client too (the phone sign-in page needs its own branding)', () => {
    t.identity.resourceCountIs('AWS::Cognito::ManagedLoginBranding', 2);
    const brandings = t.identity.findResources('AWS::Cognito::ManagedLoginBranding') as Record<string, any>;
    const clients = Object.keys(t.identity.findResources('AWS::Cognito::UserPoolClient'));
    const fieldClient = clients.find((c) => c.startsWith('PoolFieldClient'))!;
    const webClient = clients.find((c) => !c.startsWith('PoolFieldClient'))!;
    const byClient = Object.fromEntries(Object.entries(brandings).map(([id, b]) => [b.Properties.ClientId.Ref, { id, b }]));
    expect(Object.keys(byClient).sort()).toEqual([fieldClient, webClient].sort());
    // The web client's branding keeps its logical id, so a deploy updates nothing on it.
    expect(byClient[webClient].id).toMatch(/^LoginBranding/);
    expect(byClient[fieldClient].b.Properties.Settings).toEqual(byClient[webClient].b.Properties.Settings);
    expect(byClient[fieldClient].b.Properties.Assets).toEqual(byClient[webClient].b.Properties.Assets);
    expect(JSON.stringify(byClient[fieldClient].b.DependsOn)).toContain('HostedUi');
  });

  it('brands the managed login for the app client with a light-mode logo and our colours', () => {
    const all = Object.values(t.identity.findResources('AWS::Cognito::ManagedLoginBranding')) as any[];
    const clientId = Object.keys(t.identity.findResources('AWS::Cognito::UserPoolClient')).find((c) => !c.startsWith('PoolFieldClient'))!;
    const b = all.find((x) => x.Properties.ClientId.Ref === clientId);
    expect(b.Properties.UseCognitoProvidedValues).toBe(false);
    expect(b.Properties.ClientId).toEqual({ Ref: clientId });
    expect(b.Properties.Assets).toHaveLength(1);
    const [a] = b.Properties.Assets;
    expect({ Category: a.Category, ColorMode: a.ColorMode, Extension: a.Extension }).toEqual({ Category: 'FORM_LOGO', ColorMode: 'LIGHT', Extension: 'WEBP' });
    expect(Buffer.from(a.Bytes, 'base64').length).toBeLessThan(100 * 1024);
    const settings = JSON.stringify(b.Properties.Settings).toLowerCase();
    expect(settings).toContain('02155a');
    expect(settings).toContain('958a76');
    expect(JSON.stringify(b.DependsOn)).toContain('HostedUi');
  });

  it('custom sign-in domain is added next to the prefix domain, and the web build points at it', () => {
    const cert = 'arn:aws:acm:us-east-1:000000000000:certificate/abc';
    const base = { envName: 'staging' as const, account: '000000000000', originDomain: 'o.example.org', alertEmail: 'a@b.c', sesDomain: 'example.org' };
    const id = Template.fromStack(buildApp({ ...base, authDomain: 'auth.example.org', authCertificateArn: cert }).identity);
    id.resourceCountIs('AWS::Cognito::UserPoolDomain', 2);
    id.hasResourceProperties('AWS::Cognito::UserPoolDomain', { Domain: 'bms-staging-000000000000', ManagedLoginVersion: 2 });
    id.hasResourceProperties('AWS::Cognito::UserPoolDomain', {
      Domain: 'auth.example.org', CustomDomainConfig: { CertificateArn: cert }, ManagedLoginVersion: 2,
    });
    const outs = id.toJSON().Outputs;
    expect(outs.VITECOGNITODOMAIN.Value).toBe('auth.example.org');
    expect(Object.keys(outs)).toContain('AuthDomainCloudFrontTarget');
    // without authDomain: one prefix domain, and the output stays the prefix host
    const plain = Template.fromStack(buildApp(base).identity);
    plain.resourceCountIs('AWS::Cognito::UserPoolDomain', 1);
    expect(Object.keys(plain.toJSON().Outputs)).not.toContain('AuthDomainCloudFrontTarget');
  });

  it('authDomain and authCertificateArn come together, and the certificate is in us-east-1', () => {
    const base = { envName: 'staging' as const, account: '000000000000', originDomain: 'o.example.org', alertEmail: 'a@b.c', sesDomain: 'example.org' };
    expect(() => buildApp({ ...base, authDomain: 'auth.example.org' })).toThrow(/authCertificateArn is required/);
    expect(() => buildApp({ ...base, authCertificateArn: 'arn:aws:acm:us-east-1:0:certificate/x' })).toThrow(/requires authDomain/);
    expect(() => buildApp({ ...base, authDomain: 'auth.example.org', authCertificateArn: 'arn:aws:acm:eu-west-1:0:certificate/x' })).toThrow(/us-east-1/);
  });

  it('SES domain identity with DKIM', () => {
    t.identity.hasResourceProperties('AWS::SES::EmailIdentity', { EmailIdentity: 'example.org' });
  });
});

describe('backup', () => {
  it('has a locked vault, weekly copy to us-west-2 and a DR vault', () => {
    t.backup.hasResourceProperties('AWS::Backup::BackupVault', { LockConfiguration: Match.objectLike({ MinRetentionDays: Match.anyValue() }) });
    t.backup.hasResourceProperties('AWS::Backup::BackupPlan', {
      BackupPlan: Match.objectLike({
        BackupPlanRule: Match.arrayWith([
          Match.objectLike({
            ScheduleExpression: Match.stringLikeRegexp('SUN'),
            CopyActions: [Match.objectLike({ DestinationBackupVaultArn: Match.stringLikeRegexp('us-west-2') })],
          }),
        ]),
      }),
    });
    t.backupDr.hasResourceProperties('AWS::Backup::BackupVault', {});
    expect(s.backupDr.region).toBe('us-west-2');
  });
});

describe('monitoring', () => {
  it('alerts: metric filter on $.alert, health, memory and OOM alarms to SNS', () => {
    t.monitoring.hasResourceProperties('AWS::Logs::MetricFilter', { FilterPattern: '{ $.alert = "*" }' });
    t.monitoring.resourceCountIs('AWS::CloudWatch::Alarm', 10); // alert lines, health, memory, oom + 6 Phase 4b application alarms
    t.monitoring.hasResourceProperties('AWS::CloudWatch::Alarm', { MetricName: 'mem_used_percent', Threshold: 80 });
    t.monitoring.hasResourceProperties('AWS::SNS::Subscription', { Protocol: 'email', Endpoint: 'ops@example.org' });
  });

  it('budgets at 50/80/100% of 83 USD to SNS', () => {
    t.monitoring.hasResourceProperties('AWS::Budgets::Budget', {
      Budget: Match.objectLike({ BudgetLimit: { Amount: 83, Unit: 'USD' }, TimeUnit: 'MONTHLY' }),
      NotificationsWithSubscribers: Match.arrayWith([
        Match.objectLike({ Notification: Match.objectLike({ Threshold: 50 }) }),
        Match.objectLike({ Notification: Match.objectLike({ Threshold: 80 }) }),
        Match.objectLike({ Notification: Match.objectLike({ Threshold: 100 }) }),
      ]),
    });
  });

  it('CloudTrail management events on', () => {
    t.monitoring.hasResourceProperties('AWS::CloudTrail::Trail', { IsLogging: true, IncludeGlobalServiceEvents: true, EnableLogFileValidation: true });
  });
});

describe('deploy role', () => {
  const stmts = () => {
    const pol = Object.values(t.deploy.findResources('AWS::IAM::Policy'))[0] as any;
    return pol.Properties.PolicyDocument.Statement as any[];
  };
  it('trusts only the GitHub environment for this env', () => {
    t.deploy.hasResourceProperties('AWS::IAM::Role', {
      RoleName: 'bms-prod-github-deploy',
      AssumeRolePolicyDocument: {
        Statement: [Match.objectLike({
          Action: 'sts:AssumeRoleWithWebIdentity',
          Condition: { StringEquals: Match.objectLike({
            'token.actions.githubusercontent.com:aud': 'sts.amazonaws.com',
            'token.actions.githubusercontent.com:sub': 'repo:OWNER/REPO:environment:prod',
          }) },
        })],
      },
    });
  });
  it('scopes SendCommand to the instance and AWS-RunShellScript', () => {
    const s = stmts().find((x) => x.Action === 'ssm:SendCommand');
    expect(s.Resource).toHaveLength(2);
    expect(JSON.stringify(s.Resource)).toContain(':instance/');
    expect(JSON.stringify(s.Resource)).toContain('document/AWS-RunShellScript');
  });
  it('has no wildcard resources except ECR auth token and GetCommandInvocation', () => {
    for (const x of stmts()) {
      const wild = [x.Resource].flat().includes('*');
      if (wild) expect([x.Action].flat().every((a: string) => ['ecr:GetAuthorizationToken', 'ssm:GetCommandInvocation'].includes(a))).toBe(true);
    }
  });
  it('scopes invalidation to the distribution and ECR push to the two repos', () => {
    const inv = stmts().find((x) => x.Action === 'cloudfront:CreateInvalidation');
    expect(JSON.stringify(inv.Resource)).toContain('distribution/');
    const ecr = stmts().find((x) => [x.Action].flat().includes('ecr:PutImage'));
    expect(ecr.Resource).toHaveLength(2);
  });
  it('can use the data key only through S3 and only for the web bucket (uploads to the KMS-encrypted bucket)', () => {
    const k = stmts().find((x) => [x.Action].flat().includes('kms:GenerateDataKey*'));
    expect(k).toBeDefined();
    expect([k.Action].flat().sort()).toEqual(['kms:Decrypt', 'kms:GenerateDataKey*']);
    expect(k.Condition.StringEquals['kms:ViaService']).toMatch(/^s3\./);
    const ctx = JSON.stringify(k.Condition.StringLike['kms:EncryptionContext:aws:s3:arn']);
    expect(ctx).toContain('WebBucket');
    expect(ctx).not.toMatch(/FilesBucket|AuditBucket/);
  });
  it('reads the origin settings and writes only the origin certificate parameters (renewal)', () => {
    const get = stmts().find((x) => x.Action === 'ssm:GetParameter');
    const res = JSON.stringify(get.Resource);
    for (const n of ['origin-tls/cert', 'origin-tls/key', 'origin-protocol', 'origin-domain', 'app-base-url']) expect(res).toContain(`:parameter/bms/${n}`);
    expect(get.Resource).toHaveLength(5);
    const put = stmts().find((x) => x.Action === 'ssm:PutParameter');
    expect(put.Resource).toHaveLength(2);
    expect(JSON.stringify(put.Resource)).toMatch(/parameter\/bms\/origin-tls\/cert.*parameter\/bms\/origin-tls\/key/);
    expect(JSON.stringify(stmts())).not.toMatch(/parameter\/bms\/(db|origin-secret)/);
  });
  it('outputs what the pipeline needs', () => {
    const keys = Object.keys(t.deploy.toJSON().Outputs);
    for (const k of ['ApiRepoUri', 'WorkerRepoUri', 'InstanceId', 'WebBucket', 'DistributionId', 'DeployRoleArn']) expect(keys).toContain(k);
  });
});

describe('staging without a domain (originProtocol=http)', () => {
  let h: Record<keyof BmsStacks, Template>;
  beforeAll(() => {
    const st = buildApp({ envName: 'staging', account: '000000000000', originProtocol: 'http', alertEmail: 'a@b.c' });
    h = Object.fromEntries(Object.entries(st).map(([k, v]) => [k, Template.fromStack(v)])) as typeof h;
  });

  it('host SG: exactly one ingress, port 80 from the CloudFront prefix list, no 443', () => {
    const rules = Object.values(h.network.findResources('AWS::EC2::SecurityGroupIngress')) as { Properties: Record<string, any> }[];
    const hostId = Object.keys(h.network.findResources('AWS::EC2::SecurityGroup', {
      Properties: { GroupDescription: Match.stringLikeRegexp('BMS API host') },
    }))[0];
    const onHost = rules.filter((r) => r.Properties.GroupId?.['Fn::GetAtt']?.[0] === hostId);
    expect(onHost).toHaveLength(1);
    expect(onHost[0].Properties).toMatchObject({ IpProtocol: 'tcp', FromPort: 80, ToPort: 80, SourcePrefixListId: 'pl-3b927c52' });
    expect(onHost[0].Properties.CidrIp).toBeUndefined();
  });

  it('CloudFront reaches the EIP public DNS name over HTTP_ONLY port 80', () => {
    const cfg = (Object.values(h.edge.findResources('AWS::CloudFront::Distribution'))[0] as any).Properties.DistributionConfig;
    const custom = cfg.Origins.filter((o: any) => o.CustomOriginConfig);
    expect(custom).toHaveLength(1);
    expect(custom[0].CustomOriginConfig).toMatchObject({ OriginProtocolPolicy: 'http-only', HTTPPort: 80 });
    expect(custom[0].OriginCustomHeaders).toBeUndefined();
    // Cross-stack import of the compute stack's EIP-derived DNS name.
    expect(JSON.stringify(custom[0].DomainName)).toContain('Fn::ImportValue');
    // Viewers stay HTTPS.
    expect(cfg.DefaultCacheBehavior.ViewerProtocolPolicy).toBe('redirect-to-https');
    const out = h.compute.toJSON().Outputs.HostPublicDnsName.Value;
    expect(JSON.stringify(out)).toContain('compute-1.amazonaws.com');
    // The rotation Lambda locates the origin by the same (imported) name.
    const fn = Object.values(h.edge.findResources('AWS::Lambda::Function', {
      Properties: { Environment: { Variables: Match.objectLike({ ORIGIN_SECRET_PARAM: '/bms/origin-secret' }) } },
    }))[0] as any;
    expect(fn.Properties.Environment.Variables.ORIGIN_DOMAIN).toEqual(custom[0].DomainName);
    h.edge.resourceCountIs('AWS::CloudFormation::CustomResource', 1);
  });

  it('the EIP DNS export exists in both modes, so switching modes never strands an in-use export', () => {
    const exportsOf = (tpl: Template) => Object.values(tpl.toJSON().Outputs ?? {}).filter((o: any) => o.Export).map((o: any) => o.Export.Name);
    const https = buildApp({ envName: 'staging', account: '000000000000', originDomain: 'o.example.org', alertEmail: 'a@b.c', sesDomain: 'example.org' });
    const httpExports = exportsOf(h.compute);
    expect(httpExports.some((n: string) => n.includes('HostEipPublicIp'))).toBe(true);
    expect(exportsOf(Template.fromStack(https.compute))).toEqual(httpExports);
  });

  it('Cognito URLs follow the CloudFront domain; no SES domain yet means the Cognito default sender', () => {
    const client = Object.values(h.identity.findResources('AWS::Cognito::UserPoolClient'))[0] as any;
    expect(JSON.stringify(client.Properties.CallbackURLs)).toContain('Fn::ImportValue');
    h.identity.resourceCountIs('AWS::SES::EmailIdentity', 0);
    h.identity.hasResourceProperties('AWS::Cognito::UserPool', { EmailConfiguration: { EmailSendingAccount: 'COGNITO_DEFAULT' } });
  });
});

describe('origin mode guards', () => {
  const base = { account: '000000000000', alertEmail: 'a@b.c', sesDomain: 'example.org' };
  it('prod throws in http mode, even with an origin domain', () => {
    expect(() => buildApp({ ...base, envName: 'prod', originProtocol: 'http', originDomain: 'o.example.org' })).toThrow(/Production must use originProtocol=https/);
  });
  it('prod throws without an origin domain', () => {
    expect(() => buildApp({ ...base, envName: 'prod' })).toThrow(/originDomain is required/);
  });
  it('staging https without an origin domain throws', () => {
    expect(() => buildApp({ ...base, envName: 'staging', originProtocol: 'https' })).toThrow(/originDomain is required/);
  });
  it('prod throws without an SES domain', () => {
    expect(() => buildApp({ ...base, envName: 'prod', originDomain: 'o.example.org', sesDomain: undefined })).toThrow(/sesDomain is required/);
  });
  it('rejects a sender outside the SES domain', () => {
    expect(() => buildApp({ ...base, envName: 'staging', originDomain: 'o.example.org', emailFrom: 'x@other.org' })).toThrow(/sesDomain/);
  });
  it('honours an explicit emailFrom', () => {
    const st = buildApp({ ...base, envName: 'staging', originDomain: 'o.example.org', emailFrom: 'bms@example.org' });
    Template.fromStack(st.identity).hasResourceProperties('AWS::Cognito::UserPool', {
      EmailConfiguration: Match.objectLike({ From: Match.stringLikeRegexp('bms@example.org') }),
    });
  });
});

describe('CLI context (bin/bms.ts path)', () => {
  const fromCtx = (c: Record<string, string>) => configFromContext((k) => (c[k] === '' ? undefined : c[k]));
  it('offline dummy synth still gets placeholders', () => {
    expect(() => buildApp(fromCtx({ env: 'prod' }))).not.toThrow();
  });
  it('a real prod account gets no placeholder domains, so the prod guards fire', () => {
    expect(() => buildApp(fromCtx({ env: 'prod', account: '123456789012', region: 'eu-central-1' }))).toThrow(/sesDomain is required|originDomain is required/);
    expect(() => buildApp(fromCtx({ env: 'prod', account: '123456789012', region: 'eu-central-1', sesDomain: 'example.org' }))).toThrow(/originDomain is required/);
    expect(() => buildApp(fromCtx({ env: 'prod', account: '123456789012', region: 'eu-central-1', originDomain: 'o.example.org' }))).toThrow(/sesDomain is required/);
    expect(() => buildApp(fromCtx({ env: 'prod', originProtocol: 'http' }))).toThrow(/Production must use originProtocol=https/);
  });
  it('rejects env names other than prod/staging', () => {
    for (const env of ['Prod', 'production', 'PROD', 'dev']) expect(() => fromCtx({ env })).toThrow(/-c env must be one of/);
  });
  it('sesCognito and accountBudget must be exactly true or false', () => {
    expect(fromCtx({ sesCognito: 'false' }).sesCognito).toBe(false);
    expect(fromCtx({ sesCognito: 'true' }).sesCognito).toBe(true);
    expect(fromCtx({}).sesCognito).toBeUndefined();
    for (const v of ['False', 'no', '0', 'yes', 'TRUE']) {
      expect(() => fromCtx({ sesCognito: v })).toThrow(/-c sesCognito must be true or false/);
      expect(() => fromCtx({ accountBudget: v })).toThrow(/-c accountBudget must be true or false/);
    }
  });
  it('rejects unknown origin protocols', () => {
    expect(() => fromCtx({ originProtocol: 'HTTP' })).toThrow(/originProtocol/);
  });
  it('real staging account in http mode needs no domains', () => {
    expect(() => buildApp(fromCtx({ env: 'staging', account: '123456789012', region: 'eu-central-1', originProtocol: 'http' }))).not.toThrow();
  });
});

describe('SES identity before Cognito (sesCognito=false)', () => {
  const base = { envName: 'staging' as const, account: '000000000000', alertEmail: 'a@b.c', originProtocol: 'http' as const, sesDomain: 'example.org' };
  it('creates the identity but keeps the Cognito default sender', () => {
    const tpl = Template.fromStack(buildApp({ ...base, sesCognito: false }).identity);
    tpl.resourceCountIs('AWS::SES::EmailIdentity', 1);
    tpl.hasResourceProperties('AWS::Cognito::UserPool', { EmailConfiguration: { EmailSendingAccount: 'COGNITO_DEFAULT' } });
  });
  it('default wires Cognito to SES', () => {
    Template.fromStack(buildApp(base).identity).hasResourceProperties('AWS::Cognito::UserPool', {
      EmailConfiguration: Match.objectLike({ EmailSendingAccount: 'DEVELOPER' }),
    });
  });
  it('prod may also create the identity first: its DKIM records cannot exist before the first deploy', () => {
    const tpl = Template.fromStack(buildApp({ ...base, envName: 'prod', originProtocol: 'https', originDomain: 'o.example.org', sesCognito: false }).identity);
    tpl.resourceCountIs('AWS::SES::EmailIdentity', 1);
    tpl.hasResourceProperties('AWS::Cognito::UserPool', { EmailConfiguration: { EmailSendingAccount: 'COGNITO_DEFAULT' } });
  });
});

describe('account hardening (brief 2)', () => {
  const tplsOf = (st: BmsStacks) => Object.fromEntries(Object.entries(st).map(([k, v]) => [k, Template.fromStack(v)])) as Record<string, Template>;
  let stg: Record<string, Template>;
  beforeAll(() => {
    stg = tplsOf(buildApp({ envName: 'staging', account: '479323463192', originProtocol: 'http', alertEmail: 'a@b.c' }));
  });

  it('4 KMS keys per env: data, id-number and messaging (primary) and the DR key', () => {
    for (const set of [t, stg]) {
      const total = Object.values(set).reduce((n, tpl) => n + Object.keys(tpl.findResources('AWS::KMS::Key')).length, 0);
      expect(total).toBe(4);
      set.data.resourceCountIs('AWS::KMS::Key', 2);
      set.compute.resourceCountIs('AWS::KMS::Key', 1);
      set.backupDr.resourceCountIs('AWS::KMS::Key', 1);
    }
  });

  it('data key policy allows CloudTrail (account + trail ARN), logs, backup and CloudFront', () => {
    const key = Object.values(t.data.findResources('AWS::KMS::Key', { Properties: { Description: Match.stringLikeRegexp('data at rest') } }))[0] as any;
    const st = key.Properties.KeyPolicy.Statement as any[];
    const bySid = (sid: string) => st.find((s) => s.Sid === sid);
    expect(bySid('CloudTrailEncrypt').Principal.Service).toBe('cloudtrail.amazonaws.com');
    expect(bySid('CloudTrailEncrypt').Condition.StringEquals['aws:SourceAccount']).toBe('000000000000');
    expect(JSON.stringify(bySid('CloudTrailEncrypt').Condition.StringLike)).toContain('trail/*');
    expect(bySid('CloudWatchLogs').Principal.Service).toBe('logs.us-east-1.amazonaws.com');
    expect(bySid('CloudFrontOacRead').Condition.StringEquals['aws:SourceAccount']).toBe('000000000000');
    // RDS, buckets, EBS, backup vault and trail all use it.
    t.backup.hasResourceProperties('AWS::Backup::BackupVault', { EncryptionKeyArn: Match.anyValue() });
    expect(JSON.stringify(t.monitoring.findResources('AWS::CloudTrail::Trail'))).toContain('DataKey');
  });

  it('staging: governance locks with short retention; deletable', () => {
    stg.data.hasResourceProperties('AWS::S3::Bucket', {
      ObjectLockConfiguration: { ObjectLockEnabled: 'Enabled', Rule: { DefaultRetention: { Mode: 'GOVERNANCE', Days: 1 } } },
    });
    for (const tpl of [stg.backup, stg.backupDr]) {
      const v = Object.values(tpl.findResources('AWS::Backup::BackupVault'))[0] as any;
      expect(v.Properties.LockConfiguration).toEqual({ MinRetentionDays: 1, MaxRetentionDays: 2 }); // no ChangeableForDays = governance
      expect(v.DeletionPolicy).toBe('Delete');
    }
    const plan = (Object.values(stg.backup.findResources('AWS::Backup::BackupPlan'))[0] as any).Properties.BackupPlan.BackupPlanRule[0];
    expect(plan.Lifecycle.DeleteAfterDays).toBe(1);
    for (const r of Object.values(stg.data.findResources('AWS::S3::Bucket')) as any[]) expect(r.DeletionPolicy).toBe('Delete');
    expect((Object.values(stg.data.findResources('AWS::RDS::DBInstance'))[0] as any).DeletionPolicy).not.toBe('Retain');
  });

  it('prod: compliance locks unchanged', () => {
    t.data.hasResourceProperties('AWS::S3::Bucket', {
      ObjectLockConfiguration: { ObjectLockEnabled: 'Enabled', Rule: { DefaultRetention: { Mode: 'COMPLIANCE', Days: 2555 } } },
    });
    for (const tpl of [t.backup, t.backupDr]) {
      tpl.hasResourceProperties('AWS::Backup::BackupVault', { LockConfiguration: { MinRetentionDays: 7, MaxRetentionDays: 365, ChangeableForDays: 3 } });
    }
  });

  it('budget: one per account (prod by default), before credits, 50/80/100 actual + 100 forecast to SNS', () => {
    t.monitoring.hasResourceProperties('AWS::Budgets::Budget', {
      Budget: Match.objectLike({ BudgetName: 'bms-account-monthly', CostTypes: { IncludeCredit: false, IncludeRefund: false } }),
    });
    const b = Object.values(t.monitoring.findResources('AWS::Budgets::Budget'))[0] as any;
    const n = b.Properties.NotificationsWithSubscribers.map((x: any) => `${x.Notification.NotificationType}:${x.Notification.Threshold}`);
    expect(n).toEqual(['ACTUAL:50', 'ACTUAL:80', 'ACTUAL:100', 'FORECASTED:100']);
    for (const x of b.Properties.NotificationsWithSubscribers) expect(x.Subscribers[0].SubscriptionType).toBe('SNS');
    t.monitoring.hasResourceProperties('AWS::SNS::TopicPolicy', {
      PolicyDocument: { Statement: Match.arrayWith([Match.objectLike({ Principal: { Service: 'budgets.amazonaws.com' } })]) },
    });
    stg.monitoring.resourceCountIs('AWS::Budgets::Budget', 0);
    const withFlag = buildApp({ envName: 'staging', account: '479323463192', originProtocol: 'http', alertEmail: 'a@b.c', accountBudget: true });
    Template.fromStack(withFlag.monitoring).resourceCountIs('AWS::Budgets::Budget', 1);
  });

  it('no IAM users or access keys anywhere; deploy role sessions are 1 hour', () => {
    const withBackup = tplsOf(buildApp({ envName: 'prod', account: '000000000000', originDomain: 'o.example.org', sesDomain: 'example.org', alertEmail: 'a@b.c', backupAccountId: '111111111111' }));
    for (const set of [t, stg, withBackup]) {
      for (const tpl of Object.values(set)) {
        tpl.resourceCountIs('AWS::IAM::User', 0);
        tpl.resourceCountIs('AWS::IAM::AccessKey', 0);
      }
    }
    t.deploy.hasResourceProperties('AWS::IAM::Role', { RoleName: 'bms-prod-github-deploy', MaxSessionDuration: 3600 });
  });

  it('staging re-stops RDS daily when the host is stopped', () => {
    stg.compute.hasResourceProperties('AWS::Events::Rule', { ScheduleExpression: 'cron(0 5 * * ? *)' });
    t.compute.resourceCountIs('AWS::Events::Rule', 0);
  });

  it('backup account vault: compliance lock, own key, copy allowed from the source account only', () => {
    const st = buildApp({ envName: 'prod', account: '000000000000', originDomain: 'o.example.org', sesDomain: 'example.org', alertEmail: 'a@b.c', backupAccountId: '111111111111' });
    expect(st.backupAccount?.account).toBe('111111111111');
    expect(st.backupAccount?.region).toBe('us-east-1');
    const tpl = Template.fromStack(st.backupAccount!);
    tpl.resourceCountIs('AWS::KMS::Key', 1);
    tpl.hasResourceProperties('AWS::Backup::BackupVault', {
      BackupVaultName: 'bms-prod-xacct',
      LockConfiguration: { MinRetentionDays: 7, MaxRetentionDays: 365, ChangeableForDays: 3 },
      AccessPolicy: { Statement: [Match.objectLike({ Action: 'backup:CopyIntoBackupVault' })] },
    });
    const v = Object.values(tpl.findResources('AWS::Backup::BackupVault'))[0] as any;
    expect(JSON.stringify(v.Properties.AccessPolicy.Statement[0].Principal)).toContain(':iam::000000000000:root');
    for (const tpl2 of Object.values(tplsOf(st))) tpl2.resourceCountIs('AWS::Organizations::Organization', 0);
  });

  it('cross-account copy: prod only, adds the copy target and lets the backup account use the data key', () => {
    const arn = 'arn:aws:backup:us-east-1:111111111111:backup-vault:bms-prod-xacct';
    expect(() => buildApp({ envName: 'staging', account: '0', originProtocol: 'http', alertEmail: 'a@b.c', crossAccountCopyVaultArn: arn })).toThrow(/prod-only/);
    const st = tplsOf(buildApp({ envName: 'prod', account: '000000000000', originDomain: 'o.example.org', sesDomain: 'example.org', alertEmail: 'a@b.c', crossAccountCopyVaultArn: arn }));
    const rule = (Object.values(st.backup.findResources('AWS::Backup::BackupPlan'))[0] as any).Properties.BackupPlan.BackupPlanRule[0];
    expect(rule.CopyActions.map((c: any) => c.DestinationBackupVaultArn)).toContain(arn);
    expect(JSON.stringify(st.data.findResources('AWS::KMS::Key'))).toContain('BackupAccountCopy');
    // Default prod: no cross-account copy.
    const def = (Object.values(t.backup.findResources('AWS::Backup::BackupPlan'))[0] as any).Properties.BackupPlan.BackupPlanRule[0];
    expect(def.CopyActions).toHaveLength(1);
  });
});

describe('fix round (brief 2)', () => {
  const stgApp = () => buildApp({ envName: 'staging', account: '479323463192', originProtocol: 'http', alertEmail: 'a@b.c' });
  const hostStatements = (tpl: Template) =>
    (Object.values(tpl.findResources('AWS::IAM::Policy')) as any[]).flatMap((p) => p.Properties.PolicyDocument.Statement as any[]);

  it('host role reaches the data key only via S3 for the files and audit buckets', () => {
    const kms = hostStatements(t.compute).filter((s) => JSON.stringify(s.Action).includes('kms:'));
    const data = kms.filter((s) => JSON.stringify(s.Resource).includes('DataKey'));
    expect(data).toHaveLength(1);
    expect(data[0].Action).toEqual(['kms:Decrypt', 'kms:GenerateDataKey*']);
    expect(data[0].Condition.StringEquals['kms:ViaService']).toBe('s3.us-east-1.amazonaws.com');
    const ctx = JSON.stringify(data[0].Condition.StringLike['kms:EncryptionContext:aws:s3:arn']);
    expect(ctx).toContain('FilesBucket');
    expect(ctx).toContain('AuditBucket');
    // The ID-number key statement does not touch the data key.
    const idn = kms.filter((s) => JSON.stringify(s.Resource).includes('IdNumberKey'));
    expect(idn).toHaveLength(1);
    expect(JSON.stringify(idn[0].Resource)).not.toContain('DataKey');
  });

  it('host role can read the nightly audit files back, and never delete or unlock one', () => {
    const audit = hostStatements(t.compute).filter((s) => JSON.stringify(s.Resource).includes('AuditBucket'));
    const by = (action: string) => audit.filter((s) => [s.Action].flat().includes(action));
    // the export job reads yesterday's file to chain its hash and to know where it stopped
    expect(by('s3:GetObject')).toHaveLength(1);
    expect(JSON.stringify(by('s3:GetObject')[0].Resource)).toContain('/audit/*');
    // without this, S3 answers 403 instead of 404 for a day that has no file yet; a condition on the prefix would not match a GetObject
    expect(by('s3:ListBucket')).toHaveLength(1);
    expect(by('s3:ListBucket')[0].Condition).toBeUndefined();
    expect(audit.flatMap((s) => [s.Action].flat()).sort()).toEqual(['s3:GetObject', 's3:ListBucket', 's3:PutObject']);
  });

  it('CloudFront OAC statement is limited to distributions in this account', () => {
    const key = Object.values(t.data.findResources('AWS::KMS::Key', { Properties: { Description: Match.stringLikeRegexp('data at rest') } }))[0] as any;
    const st = (key.Properties.KeyPolicy.Statement as any[]).find((s) => s.Sid === 'CloudFrontOacRead');
    expect(JSON.stringify(st.Condition.ArnLike['aws:SourceArn'])).toContain(':distribution/*');
    expect((key.Properties.KeyPolicy.Statement as any[]).find((s) => s.Sid === 'AwsBackupGrants')).toBeUndefined();
  });

  it('BackupAccountCopy is limited to AWS Backup / RDS and the Organization', () => {
    const st = buildApp({
      envName: 'prod', account: '000000000000', originDomain: 'o.example.org', sesDomain: 'example.org', alertEmail: 'a@b.c',
      crossAccountCopyVaultArn: 'arn:aws:backup:us-east-1:111111111111:backup-vault:bms-prod-xacct', organizationId: 'o-abc123',
      backupAccountId: '111111111111',
    });
    const key = Object.values(Template.fromStack(st.data).findResources('AWS::KMS::Key', { Properties: { Description: Match.stringLikeRegexp('data at rest') } }))[0] as any;
    const s = (key.Properties.KeyPolicy.Statement as any[]).find((x) => x.Sid === 'BackupAccountCopy');
    expect(s.Condition.StringEquals['kms:ViaService']).toEqual(['backup.us-east-1.amazonaws.com', 'rds.us-east-1.amazonaws.com']);
    expect(s.Condition.StringEquals['aws:PrincipalOrgID']).toBe('o-abc123');
    expect(JSON.stringify(s.Principal)).toContain('111111111111');
    const v = Object.values(Template.fromStack(st.backupAccount!).findResources('AWS::Backup::BackupVault'))[0] as any;
    expect(v.Properties.AccessPolicy.Statement[0].Condition.StringEquals['aws:PrincipalOrgID']).toBe('o-abc123');
  });

  it('staging: web bucket, ECR repos and log groups are deleted with the stack; prod retains them', () => {
    const stg = stgApp();
    const e = Template.fromStack(stg.edge), c = Template.fromStack(stg.compute);
    const web = (tpl: Template) => (Object.values(tpl.findResources('AWS::S3::Bucket')) as any[])[0];
    expect(web(e).DeletionPolicy).toBe('Delete');
    e.hasResourceProperties('AWS::S3::BucketPolicy', Match.anyValue());
    expect(Object.keys(e.findResources('Custom::S3AutoDeleteObjects'))).toHaveLength(1);
    for (const r of Object.values(c.findResources('AWS::ECR::Repository')) as any[]) {
      expect(r.DeletionPolicy).toBe('Delete');
      expect(r.Properties.EmptyOnDelete).toBe(true);
    }
    for (const r of Object.values(c.findResources('AWS::Logs::LogGroup')) as any[]) expect(r.DeletionPolicy).toBe('Delete');
    expect(web(t.edge).DeletionPolicy).toBe('Retain');
    for (const r of Object.values(t.compute.findResources('AWS::ECR::Repository')) as any[]) expect(r.DeletionPolicy).toBe('RetainExceptOnCreate');
    for (const r of Object.values(t.compute.findResources('AWS::Logs::LogGroup')) as any[]) expect(r.DeletionPolicy).toBe('RetainExceptOnCreate');
  });

  it('staging: 1-day RDS backups, 30-day trail logs, re-stop Lambda logs kept 1 month', () => {
    const stg = stgApp();
    Template.fromStack(stg.data).hasResourceProperties('AWS::RDS::DBInstance', { BackupRetentionPeriod: 1 });
    t.data.hasResourceProperties('AWS::RDS::DBInstance', { BackupRetentionPeriod: 14 });
    Template.fromStack(stg.monitoring).hasResourceProperties('AWS::S3::Bucket', {
      LifecycleConfiguration: { Rules: [Match.objectLike({ ExpirationInDays: 30 })] },
    });
    const c = Template.fromStack(stg.compute);
    c.hasResourceProperties('AWS::Logs::LogGroup', { RetentionInDays: 30 });
    c.hasResourceProperties('AWS::Lambda::Function', { LoggingConfig: { LogGroup: Match.anyValue() } });
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Phase 4b: messaging key and SSM write scope, client IP, public page headers, alarms
// ---------------------------------------------------------------------------------------------------------------
const statements = (tpl: Template, type: string): any[] =>
  Object.values(tpl.findResources(type)).flatMap((r: any) => [r.Properties.PolicyDocument ?? r.Properties.KeyPolicy]).flatMap((d: any) => (Array.isArray(d.Statement) ? d.Statement : [d.Statement]));
const arr = (x: any): any[] => (Array.isArray(x) ? x : [x]);
const arnText = (x: any) => JSON.stringify(x);

/** CloudFront behaviours by path pattern ('' for the default) with their ResponseHeadersPolicy resolved to its config. */
function behaviours(): Record<string, { policy: any; fns: string[]; raw: any }> {
  const dist: any = Object.values(t.edge.findResources('AWS::CloudFront::Distribution'))[0];
  const cfg = dist.Properties.DistributionConfig;
  const policies = t.edge.findResources('AWS::CloudFront::ResponseHeadersPolicy');
  const fnRes = t.edge.findResources('AWS::CloudFront::Function');
  const out: Record<string, any> = {};
  for (const b of [{ ...cfg.DefaultCacheBehavior, PathPattern: '' }, ...cfg.CacheBehaviors]) {
    const ref = b.ResponseHeadersPolicyId?.Ref;
    out[b.PathPattern] = {
      policy: ref ? (policies[ref] as any).Properties.ResponseHeadersPolicyConfig : undefined,
      fns: (b.FunctionAssociations ?? []).map((f: any) => (fnRes[f.FunctionARN['Fn::GetAtt'][0]] as any).Properties.FunctionCode),
      raw: b,
    };
  }
  return out;
}
const headerOf = (policy: any, name: string) =>
  (policy.CustomHeadersConfig?.Items ?? []).find((h: any) => h.Header.toLowerCase() === name.toLowerCase())?.Value;

describe('Phase 4b infrastructure', () => {
  it('with enableWaf=false no AWS::WAFv2 resource exists in any stack', () => {
    for (const tpl of allTemplates()) {
      const types = Object.values(tpl.toJSON().Resources ?? {}).map((r: any) => r.Type);
      expect(types.filter((x: string) => x.startsWith('AWS::WAFv2::'))).toEqual([]);
    }
  });

  it('messaging key: rotation on, alias bms-<env>-messaging', () => {
    t.compute.hasResourceProperties('AWS::KMS::Key', { EnableKeyRotation: true, Description: Match.stringLikeRegexp('messaging') });
    t.compute.hasResourceProperties('AWS::KMS::Alias', { AliasName: 'alias/bms-prod-messaging' });
    t.compute.hasResourceProperties('AWS::SSM::Parameter', { Name: '/bms/messaging-key-alias', Type: 'String', Value: 'alias/bms-prod-messaging' });
  });

  it('the host role can PutParameter only under /bms/twilio/* and /bms/turnstile/*', () => {
    const put = statements(t.compute, 'AWS::IAM::Policy').filter((st) => arr(st.Action).includes('ssm:PutParameter'));
    expect(put).toHaveLength(1);
    expect(put[0].Effect).toBe('Allow');
    expect(arr(put[0].Action)).toEqual(['ssm:PutParameter']);
    const res = arnText(put[0].Resource);
    expect(res).toContain('parameter/bms/twilio/*');
    expect(res).toContain('parameter/bms/turnstile/*');
    expect(arr(put[0].Resource)).toHaveLength(2);
    // No other statement lets the host write SSM parameters, and no wildcard resource carries PutParameter.
    for (const st of statements(t.compute, 'AWS::IAM::Policy')) {
      if (st === put[0]) continue;
      expect(arr(st.Action).filter((a: string) => /^ssm:(Put|Delete|Label|Add)/.test(a) || a === 'ssm:*' || a === '*')).toEqual([]);
    }
  });

  it('the host role may Encrypt/Decrypt with the messaging key only for the twilio and turnstile PARAMETER_ARN context', () => {
    const keyId = Object.entries(t.compute.findResources('AWS::KMS::Key')).find(([, r]: any) => String(r.Properties.Description).includes('messaging'))![0];
    const idStatements = statements(t.compute, 'AWS::IAM::Policy').filter((st) => arnText(st.Resource).includes(keyId) && arr(st.Action).includes('kms:Encrypt'));
    expect(idStatements).toHaveLength(1);
    const st = idStatements[0];
    expect(arr(st.Action).sort()).toEqual(['kms:Decrypt', 'kms:Encrypt']);
    const describe = statements(t.compute, 'AWS::IAM::Policy').filter((s2) => arr(s2.Action).includes('kms:DescribeKey') && arnText(s2.Resource).includes(keyId));
    expect(describe).toHaveLength(1);
    expect(describe[0].Condition).toBeUndefined();
    const ctx = st.Condition.StringLike['kms:EncryptionContext:PARAMETER_ARN'];
    expect(arnText(ctx)).toContain('parameter/bms/twilio/*');
    expect(arnText(ctx)).toContain('parameter/bms/turnstile/*');
  });

  it('the messaging key policy limits Encrypt and Decrypt to the PARAMETER_ARN context of those paths', () => {
    const key: any = Object.values(t.compute.findResources('AWS::KMS::Key')).find((r: any) => String(r.Properties.Description).includes('messaging'));
    const deny = key.Properties.KeyPolicy.Statement.find((st: any) => st.Effect === 'Deny');
    expect(arr(deny.Action).sort()).toEqual(['kms:Decrypt', 'kms:Encrypt']);
    expect(deny.Principal).toEqual({ AWS: '*' });
    const ctx = deny.Condition.StringNotLike['kms:EncryptionContext:PARAMETER_ARN'];
    expect(arnText(ctx)).toContain('parameter/bms/twilio/*');
    expect(arnText(ctx)).toContain('parameter/bms/turnstile/*');
    expect(arr(ctx)).toHaveLength(2);
  });

  it('/apply/* responses carry a CSP that allows challenges.cloudflare.com; /id does not', () => {
    const b = behaviours();
    // the address of the files bucket is known only at deploy: the policy that names it is a join
    const csp = (p: any): string => {
      const v = p.SecurityHeadersConfig.ContentSecurityPolicy.ContentSecurityPolicy;
      return typeof v === 'string' ? v : v['Fn::Join'][1].map((x: any) => (typeof x === 'string' ? x : JSON.stringify(x))).join('');
    };
    const apply = b['/apply/*'].policy;
    // the family's documents go from the browser straight to the files bucket; the other public page sends nothing anywhere
    expect(csp(apply)).toMatch(/connect-src 'self' https:\/\/[^;]*FilesBucket[^;]*RegionalDomainName/);
    expect(csp(b['/id'].policy)).toMatch(/connect-src 'self'(;|$)/);
    expect(csp(apply)).toMatch(/script-src [^;]*https:\/\/challenges\.cloudflare\.com/);
    expect(csp(apply)).toMatch(/frame-src [^;]*https:\/\/challenges\.cloudflare\.com/);
    const id = b['/id'].policy;
    expect(Object.keys(b).filter((p) => p.startsWith('/id')).sort()).toEqual(['/id', '/id/*']);
    expect(b['/id/*'].policy).toEqual(id);
    expect(Object.keys(b)).not.toContain('/id*');
    // /index.html and other "id..." paths match no public-page behaviour (they fall to the default SPA behaviour).
    expect(b['/index.html']).toBeUndefined();
    expect(b['/id'].fns.join('\n')).not.toMatch(/index\.html/);
    expect(csp(id)).not.toContain('cloudflare');
    // the portrait is shown from a blob: URL; no other image origin, and blob: is not allowed on the other public page
    expect(csp(id)).toMatch(/img-src 'self' data: blob:(;|$)/);
    expect(csp(apply)).not.toContain('blob:');
    expect(csp(id)).toMatch(/default-src 'self'/);
    expect(csp(id)).toMatch(/frame-ancestors 'none'/);
    for (const p of [apply, id]) {
      expect(p.SecurityHeadersConfig.ContentSecurityPolicy.Override).toBe(true);
      expect(headerOf(p, 'Cache-Control')).toBe('no-store');
      expect(headerOf(p, 'X-Robots-Tag')).toBe('noindex');
      expect(p.SecurityHeadersConfig.ReferrerPolicy).toMatchObject({ ReferrerPolicy: 'no-referrer', Override: true });
    }
    // Both read the SPA bucket with caching off and rewrite to their own entry page.
    for (const [path, entry] of [['/apply/*', '/apply.html'], ['/id', '/id.html'], ['/id/*', '/id.html']] as const) {
      expect(b[path].fns.join('\n')).toContain(entry);
      expect(b[path].raw.CachePolicyId).toBe('4135ea2d-6df8-44a3-9df3-4b5a84be39ad'); // CachingDisabled
    }
  });

  it('the default behaviour carries a staff CSP in report-only mode, without Turnstile', () => {
    const p = behaviours()[''].policy;
    const ro = JSON.stringify(headerOf(p, 'Content-Security-Policy-Report-Only'));
    expect(ro).toMatch(/default-src 'self'/);
    // Family documents are shown inside the page from the files bucket, and from no other bucket.
    expect(ro).toMatch(/img-src 'self' data: https:\/\/[^;]*FilesBucket[^;]*RegionalDomainName/);
    expect(ro).toMatch(/frame-src https:\/\/[^;]*FilesBucket[^;]*RegionalDomainName/);
    expect(ro).not.toContain('cloudflare');
    expect(headerOf(p, 'Content-Security-Policy')).toBeUndefined();
    expect(p.SecurityHeadersConfig?.ContentSecurityPolicy).toBeUndefined();
    expect(headerOf(p, 'Cache-Control')).toBe('no-cache'); // unchanged
  });

  it('the client-ip function overwrites x-bms-client-ip on /api/*', () => {
    const b = behaviours();
    const fn = b['/api/*'].fns.join('\n');
    expect(fn).toMatch(/headers\['x-bms-client-ip'\]\s*=\s*\{\s*value:\s*event\.viewer\.ip\s*\}/);
    // Plain assignment (no "if absent" guard): evaluate it for real with a spoofed incoming value.
    const handler = new Function(`${fn}; return handler;`)();
    const out = handler({ viewer: { ip: '203.0.113.9' }, request: { headers: { 'x-bms-client-ip': { value: '1.2.3.4' }, host: { value: 'h' } } } });
    expect(out.headers['x-bms-client-ip']).toEqual({ value: '203.0.113.9' });
    expect(out.headers.host).toEqual({ value: 'h' });
    // The webhook path gets it too, so a client cannot inject the header there either.
    expect(b['/hooks/*'].fns.join('\n')).toContain('x-bms-client-ip');
    expect(b['/api/*'].raw.OriginRequestPolicyId).toBe(b['/hooks/*'].raw.OriginRequestPolicyId);
  });

  it('adds six log-metric alarms on the existing topic, and no Cognito alarm (metric not provably free)', () => {
    const names = ['Api5xxRate', 'ApiLatencyP95', 'PublicRefusals', 'InvalidTokenBurst', 'MessagingFailureRate', 'MessagingSpendDaily'];
    const filters = Object.values(t.monitoring.findResources('AWS::Logs::MetricFilter')) as any[];
    for (const n of names) {
      const f = filters.find((x) => x.Properties.MetricTransformations[0].MetricName === n);
      expect(f, n).toBeTruthy();
      expect(f.Properties.FilterPattern).toBe(`{ $.metric = "${n}" }`);
      expect(f.Properties.MetricTransformations[0].MetricNamespace).toBe('BMS');
      const alarm = Object.values(t.monitoring.findResources('AWS::CloudWatch::Alarm')).find((a: any) => a.Properties.MetricName === n) as any;
      expect(alarm, n).toBeTruthy();
      expect(alarm.Properties.AlarmActions).toHaveLength(1);
      expect(alarm.Properties.TreatMissingData).toBe('notBreaching');
    }
    const lat = Object.values(t.monitoring.findResources('AWS::CloudWatch::Alarm')).find((a: any) => a.Properties.MetricName === 'ApiLatencyP95') as any;
    expect(lat.Properties.ExtendedStatistic).toBe('p95');
    expect(Object.keys(t.monitoring.findResources('AWS::CloudWatch::Alarm'))).toHaveLength(4 + 6);
    expect(JSON.stringify(t.monitoring.toJSON())).not.toContain('SignInThrottles');
  });
});
