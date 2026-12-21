/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect } from 'vitest';
import { Template } from 'aws-cdk-lib/assertions';
import { buildApp, type BmsStacks } from '../lib/app';
import { configFromContext } from '../lib/cli-config';
import type { BmsConfig } from '../lib/config';

const base: BmsConfig = {
  envName: 'prod',
  account: '000000000000',
  originDomain: 'origin.example.org',
  alertEmail: 'ops@example.org',
  sesDomain: 'example.org',
  appDomain: 'app.example.org',
  appCertificateArn: 'arn:aws:acm:us-east-1:000000000000:certificate/app',
};
const templates = (s: BmsStacks) => Object.values(s).map((st) => Template.fromStack(st));
const acls = (tpl: Template) => Object.entries(tpl.findResources('AWS::WAFv2::WebACL'));
const ruleByName = (acl: any, name: string) => acl.Properties.Rules.find((r: any) => r.Name === name);

describe('optional WAF', () => {
  it('with enableWaf=false no AWS::WAFv2 resource exists in any stack', () => {
    for (const cfg of [base, { ...base, enableWaf: false, enableCognitoWaf: false }]) {
      for (const tpl of templates(buildApp(cfg))) {
        const types = Object.values(tpl.toJSON().Resources ?? {}).map((r: any) => r.Type);
        expect(types.filter((x: string) => x.startsWith('AWS::WAFv2::'))).toEqual([]);
      }
      // The distribution carries no WebACLId either.
    }
    const edge = Template.fromStack(buildApp(base).edge);
    const dist: any = Object.values(edge.findResources('AWS::CloudFront::Distribution'))[0];
    expect(dist.Properties.DistributionConfig.WebACLId).toBeUndefined();
  });

  it('with enableWaf=true a CLOUDFRONT WebACL is associated with the app distribution in count mode, rate rules /apply 100 and /api 2000 per 5 min, /hooks/twilio excluded from body rules', () => {
    const s = buildApp({ ...base, enableWaf: true });
    const edge = Template.fromStack(s.edge);
    const found = acls(edge);
    expect(found).toHaveLength(1);
    const [id, acl] = found[0] as [string, any];
    expect(acl.Properties.Scope).toBe('CLOUDFRONT');
    expect(acl.Properties.DefaultAction).toEqual({ Allow: {} });
    const dist: any = Object.values(edge.findResources('AWS::CloudFront::Distribution'))[0];
    expect(dist.Properties.DistributionConfig.WebACLId).toEqual({ 'Fn::GetAtt': [id, 'Arn'] });

    const apply = ruleByName(acl, 'RateApply').Statement.RateBasedStatement;
    expect(apply).toMatchObject({ Limit: 100, EvaluationWindowSec: 300, AggregateKeyType: 'IP' });
    expect(JSON.stringify(apply.ScopeDownStatement)).toContain('/apply/');
    const pub = ruleByName(acl, 'RatePublicApi').Statement.RateBasedStatement;
    expect(pub).toMatchObject({ Limit: 100, EvaluationWindowSec: 300 });
    expect(JSON.stringify(pub.ScopeDownStatement)).toContain('/api/public/');
    const api = ruleByName(acl, 'RateApi').Statement.RateBasedStatement;
    expect(api).toMatchObject({ Limit: 2000, EvaluationWindowSec: 300 });
    expect(JSON.stringify(api.ScopeDownStatement)).toContain('/api/');

    // Count mode everywhere: rate rules count, managed groups are overridden to count.
    for (const r of acl.Properties.Rules) {
      if (r.Statement.RateBasedStatement) expect(r.Action).toEqual({ Count: {} });
      else expect(r.OverrideAction).toEqual({ Count: {} });
    }
    // Body rules skip the Twilio webhook (managed groups all carry a NOT(/hooks/twilio/) scope-down) but the rate rules stay.
    for (const n of ['Common', 'KnownBadInputs']) {
      expect(JSON.stringify(ruleByName(acl, n).Statement.ManagedRuleGroupStatement.ScopeDownStatement)).toContain('/hooks/twilio/');
    }
    expect(JSON.stringify(ruleByName(acl, 'CommonField').Statement.ManagedRuleGroupStatement.RuleActionOverrides)).toContain('SizeRestrictions_BODY');
    // Only the app distribution stack holds a WebACL.
    expect(acls(Template.fromStack(s.identity))).toHaveLength(0);
  });

  it('wafMode=block blocks rate rules and enforces managed groups', () => {
    const edge = Template.fromStack(buildApp({ ...base, enableWaf: true, wafMode: 'block' }).edge);
    const acl: any = acls(edge)[0][1];
    for (const r of acl.Properties.Rules) {
      if (r.Statement.RateBasedStatement) expect(r.Action).toEqual({ Block: {} });
      else expect(r.OverrideAction).toEqual({ None: {} });
    }
  });

  it('enableCognitoWaf=true adds a REGIONAL WebACL associated with the user pool', () => {
    const s = buildApp({ ...base, enableCognitoWaf: true });
    const idt = Template.fromStack(s.identity);
    const found = acls(idt);
    expect(found).toHaveLength(1);
    expect((found[0][1] as any).Properties.Scope).toBe('REGIONAL');
    idt.resourceCountIs('AWS::WAFv2::WebACLAssociation', 1);
    idt.hasResourceProperties('AWS::WAFv2::WebACLAssociation', {
      WebACLArn: { 'Fn::GetAtt': [found[0][0], 'Arn'] },
      ResourceArn: { 'Fn::GetAtt': [Object.keys(idt.findResources('AWS::Cognito::UserPool'))[0], 'Arn'] },
    });
    // The CloudFront ACL is independent of the Cognito flag.
    expect(acls(Template.fromStack(s.edge))).toHaveLength(0);
  });

  it('context flags: enableWaf, enableCognitoWaf and wafMode parse; defaults are off/count; bad values are rejected', () => {
    const cfg = (o: Record<string, string>) => configFromContext((k) => o[k]);
    expect(cfg({})).toMatchObject({ enableWaf: false, enableCognitoWaf: false, wafMode: 'count' });
    expect(cfg({ enableWaf: 'true', enableCognitoWaf: 'true', wafMode: 'block' })).toMatchObject({ enableWaf: true, enableCognitoWaf: true, wafMode: 'block' });
    expect(() => cfg({ wafMode: 'warn' })).toThrow(/wafMode/);
    expect(() => cfg({ enableWaf: 'yes' })).toThrow(/enableWaf/);
  });
});
