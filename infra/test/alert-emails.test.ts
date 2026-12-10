import { describe, it, expect } from 'vitest';
import { Template } from 'aws-cdk-lib/assertions';
import { buildApp } from '../lib/app';
import { alertEmails } from '../lib/monitoring-stack';

describe('alert emails', () => {
  it('splits and trims a comma-separated list', () => {
    expect(alertEmails('a@x.org, b@y.us')).toEqual(['a@x.org', 'b@y.us']);
  });
  it('rejects empty and malformed addresses', () => {
    expect(() => alertEmails(' , ')).toThrow();
    expect(() => alertEmails('a@x.org, not-an-email')).toThrow(/invalid/);
  });
  it('subscribes every address to the alert topic', () => {
    const s = buildApp({ envName: 'staging', account: '000000000000', originDomain: 'o.example.org', alertEmail: 'a@x.org,b@y.us', sesDomain: 'example.org' });
    const t = Template.fromStack(s.monitoring);
    t.resourceCountIs('AWS::SNS::Subscription', 2);
  });
});
