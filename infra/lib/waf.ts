import * as cloudfront from 'aws-cdk-lib/aws-cloudfront';
import type * as cognito from 'aws-cdk-lib/aws-cognito';
import * as wafv2 from 'aws-cdk-lib/aws-wafv2';
import { Construct } from 'constructs';
import type { WafMode } from './config';

export interface OptionalWafProps {
  /** false: nothing is created and undefined is returned (no billable WAFv2 resource while off). */
  enabled: boolean;
  mode: WafMode;
  /** Short name for the ACL and its metrics, e.g. `bms-prod`. */
  name: string;
  /** Only create the CLOUDFRONT-scope ACL (us-stacks.ts); the edge stack attaches it. */
  detached?: true;
  /** Attach a CLOUDFRONT-scope ACL to this distribution (the stack must be in us-east-1). */
  distribution?: cloudfront.Distribution;
  /** Attach a REGIONAL-scope ACL to this user pool. */
  userPool?: cognito.IUserPool;
}

const WINDOW_SEC = 300; // the 5-minute window the design's limits are written for

const startsWith = (prefix: string): wafv2.CfnWebACL.StatementProperty => ({
  byteMatchStatement: {
    searchString: prefix,
    fieldToMatch: { uriPath: {} },
    positionalConstraint: 'STARTS_WITH',
    textTransformations: [{ priority: 0, type: 'NONE' }],
  },
});
const not = (s: wafv2.CfnWebACL.StatementProperty): wafv2.CfnWebACL.StatementProperty => ({ notStatement: { statement: s } });
const or = (a: wafv2.CfnWebACL.StatementProperty, b: wafv2.CfnWebACL.StatementProperty): wafv2.CfnWebACL.StatementProperty => ({
  orStatement: { statements: [a, b] },
});
const and = (a: wafv2.CfnWebACL.StatementProperty, b: wafv2.CfnWebACL.StatementProperty): wafv2.CfnWebACL.StatementProperty => ({
  andStatement: { statements: [a, b] },
});

/**
 * An optional AWS WAF web ACL, attached to a CloudFront distribution (CLOUDFRONT scope) or a Cognito user pool (REGIONAL).
 * Returns undefined, creating nothing, when `enabled` is false. `mode` 'count' only records matches; 'block' enforces.
 * Design: docs/plans/2026-12-17-phase-4b-design.md section 5.12; operation and costs: docs/runbooks/waf.md.
 */
export function addOptionalWaf(scope: Construct, props: OptionalWafProps): wafv2.CfnWebACL | undefined {
  if (!props.enabled) return undefined;
  if ([props.distribution, props.userPool, props.detached].filter(Boolean).length !== 1) throw new Error('addOptionalWaf: give exactly one of distribution, userPool or detached');
  const block = props.mode === 'block';
  const regional = !!props.userPool;
  const visibility = (n: string) => ({ cloudWatchMetricsEnabled: true, sampledRequestsEnabled: true, metricName: `${props.name}-${n}` });

  let priority = 0;
  // Managed groups report through overrideAction: count never blocks, none lets the group's own actions apply.
  const managed = (
    ruleName: string,
    group: string,
    extra: { scopeDown?: wafv2.CfnWebACL.StatementProperty; overrides?: wafv2.CfnWebACL.RuleActionOverrideProperty[] } = {},
  ): wafv2.CfnWebACL.RuleProperty => ({
    name: ruleName,
    priority: priority++,
    overrideAction: block ? { none: {} } : { count: {} },
    statement: {
      managedRuleGroupStatement: {
        vendorName: 'AWS',
        name: group,
        ...(extra.scopeDown ? { scopeDownStatement: extra.scopeDown } : {}),
        ...(extra.overrides ? { ruleActionOverrides: extra.overrides } : {}),
      },
    },
    visibilityConfig: visibility(ruleName),
  });
  const rate = (ruleName: string, limit: number, scopeDown?: wafv2.CfnWebACL.StatementProperty): wafv2.CfnWebACL.RuleProperty => ({
    name: ruleName,
    priority: priority++,
    action: block ? { block: {} } : { count: {} },
    statement: {
      rateBasedStatement: {
        limit,
        evaluationWindowSec: WINDOW_SEC,
        aggregateKeyType: 'IP',
        ...(scopeDown ? { scopeDownStatement: scopeDown } : {}),
      },
    },
    visibilityConfig: visibility(ruleName),
  });

  let rules: wafv2.CfnWebACL.RuleProperty[];
  if (regional) {
    // Cognito: reputation and known-bad-input groups plus a per-IP ceiling on sign-in traffic. No path rules: the pool's
    // endpoints are Cognito's own. (Cognito's SignInThrottles metric is not alarmed here; see docs/runbooks/waf.md.)
    rules = [managed('IpReputation', 'AWSManagedRulesAmazonIpReputationList'), managed('KnownBadInputs', 'AWSManagedRulesKnownBadInputsRuleSet'), rate('RateCognito', 300)];
  } else {
    const twilio = startsWith('/hooks/twilio/');
    const field = startsWith('/api/field/');
    // Body rules skip the Twilio webhook (form-encoded bodies that trip generic rules); its rate rule below still applies.
    // The field app uploads larger bodies: its paths skip SizeRestrictions_BODY only (the rest of Common still runs on them).
    rules = [
      managed('IpReputation', 'AWSManagedRulesAmazonIpReputationList'),
      managed('Common', 'AWSManagedRulesCommonRuleSet', { scopeDown: not(or(twilio, field)) }),
      managed('CommonField', 'AWSManagedRulesCommonRuleSet', {
        scopeDown: and(field, not(twilio)),
        overrides: [{ name: 'SizeRestrictions_BODY', actionToUse: { count: {} } }],
      }),
      managed('KnownBadInputs', 'AWSManagedRulesKnownBadInputsRuleSet', { scopeDown: not(twilio) }),
      rate('RateApply', 100, startsWith('/apply/')),
      rate('RatePublicApi', 100, startsWith('/api/public/')),
      rate('RateApi', 2000, startsWith('/api/')),
    ];
  }

  const acl = new wafv2.CfnWebACL(scope, regional ? 'CognitoWebAcl' : 'CdnWebAcl', {
    name: `${props.name}-${regional ? 'cognito' : 'cdn'}`,
    scope: regional ? 'REGIONAL' : 'CLOUDFRONT',
    defaultAction: { allow: {} },
    rules,
    visibilityConfig: visibility(regional ? 'cognito' : 'cdn'),
  });

  if (props.distribution) {
    (props.distribution.node.defaultChild as cloudfront.CfnDistribution).addPropertyOverride('DistributionConfig.WebACLId', acl.attrArn);
  } else if (props.userPool) {
    new wafv2.CfnWebACLAssociation(scope, 'CognitoWebAclAssociation', { webAclArn: acl.attrArn, resourceArn: props.userPool.userPoolArn });
  }
  return acl;
}
