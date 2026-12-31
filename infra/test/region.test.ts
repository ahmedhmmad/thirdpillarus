/* eslint-disable @typescript-eslint/no-explicit-any */
import { App } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { describe, expect, it } from 'vitest';
import { buildApp } from '../lib/app';
import { configFromContext } from '../lib/cli-config';

const ACCOUNT = '222222222222';
const EU: Record<string, string> = {
  env: 'prod', account: ACCOUNT, region: 'eu-central-1', originDomain: 'origin.example.org', appDomain: 'app.example.org',
  appCertificateArn: `arn:aws:acm:us-east-1:${ACCOUNT}:certificate/app`, sesDomain: 'example.org', alertEmail: 'ops@example.org',
  githubRepo: 'owner@1/repo@2', hostAmiId: 'ami-0123456789abcdef0',
};
const build = (over: Record<string, string> = {}) => {
  const c: Record<string, string> = { ...EU, ...over };
  const app = new App();
  const stacks = buildApp(configFromContext((k) => c[k] || undefined), app);
  return { app, stacks };
};

describe('hosting in Europe (eu-central-1)', () => {
  it.each(['prod', 'staging'])('%s: every stack is in Frankfurt, the second backup copy in Ireland, and nothing points at the old US regions', (env) => {
    const { app } = build({ env });
    const assembly = app.synth();
    expect(Object.fromEntries(assembly.stacks.map((s) => [s.stackName.replace(`bms-${env}-`, ''), s.environment.region]))).toEqual({
      network: 'eu-central-1', data: 'eu-central-1', compute: 'eu-central-1', edge: 'eu-central-1', identity: 'eu-central-1',
      backup: 'eu-central-1', monitoring: 'eu-central-1', deploy: 'eu-central-1', 'backup-dr': 'eu-west-1',
    });
    expect(assembly.manifest.missing ?? []).toEqual([]);
    for (const s of assembly.stacks) {
      // CloudFront reads its certificate only in us-east-1: the one US address that stays.
      const text = JSON.stringify(s.template).replaceAll(EU.appCertificateArn!, '');
      expect(text, s.stackName).not.toMatch(/us-east-1|us-west-2|compute-1\.amazonaws/);
    }
  });

  it('uses the addresses, zones and CloudFront list of its own region', () => {
    const { stacks } = build();
    const net = Template.fromStack(stacks.network);
    const zones = Object.values<any>(net.findResources('AWS::EC2::Subnet')).map((r) => r.Properties.AvailabilityZone);
    expect([...new Set(zones)].sort()).toEqual(['eu-central-1a', 'eu-central-1b']);
    expect(JSON.stringify(net.toJSON())).toContain('pl-a3a144ca');
    expect(JSON.stringify(Template.fromStack(stacks.compute).toJSON().Outputs.HostPublicDnsName.Value)).toContain('.eu-central-1.compute.amazonaws.com');
    Template.fromStack(stacks.backup).hasResourceProperties('AWS::Backup::BackupPlan', {
      BackupPlan: { BackupPlanRule: [Match.objectLike({ CopyActions: [Match.objectLike({ DestinationBackupVaultArn: `arn:aws:backup:eu-west-1:${ACCOUNT}:backup-vault:bms-prod-dr` })] })] },
    });
  });

  it('the fixed certificate command tells the server its region', () => {
    expect(JSON.stringify(Template.fromStack(build().stacks.deploy).findResources('AWS::SSM::Document'))).toContain("AWS_REGION='eu-central-1'");
  });

  it('a real account must state its region, and only the two known regions are accepted', () => {
    expect(() => build({ region: '' })).toThrow(/region.*eu-central-1/);
    expect(() => build({ region: 'eu-west-3' })).toThrow(/eu-west-3/);
  });

  it('the optional firewall and CloudFront alarm go to us-east-1, the only place AWS accepts them', () => {
    const { app, stacks } = build({ enableWaf: 'true', extraAlarms: 'true' });
    app.synth();
    expect(stacks.edgeWaf!.region).toBe('us-east-1');
    Template.fromStack(stacks.edgeWaf!).hasResourceProperties('AWS::WAFv2::WebACL', { Scope: 'CLOUDFRONT' });
    const edge = Template.fromStack(stacks.edge);
    edge.resourceCountIs('AWS::WAFv2::WebACL', 0);
    edge.hasResourceProperties('AWS::CloudFront::Distribution', { DistributionConfig: Match.objectLike({ WebACLId: Match.anyValue() }) });
    expect(stacks.edgeAlarm!.region).toBe('us-east-1');
    const alarm = Template.fromStack(stacks.edgeAlarm!);
    alarm.hasResourceProperties('AWS::CloudWatch::Alarm', { MetricName: '5xxErrorRate', AlarmActions: [Match.anyValue()] });
    alarm.hasResourceProperties('AWS::SNS::Subscription', { Endpoint: 'ops@example.org' });
    const monitoring = JSON.stringify(Template.fromStack(stacks.monitoring).toJSON());
    expect(monitoring).not.toContain('5xxErrorRate');
    expect(monitoring).toContain('FreeStorageSpace');
  });

  it('neither US stack exists unless asked for', () => {
    const { stacks } = build();
    expect(stacks.edgeWaf).toBeUndefined();
    expect(stacks.edgeAlarm).toBeUndefined();
  });
});
