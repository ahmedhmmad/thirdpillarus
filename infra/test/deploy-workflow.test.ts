import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

const path = join(__dirname, '..', '..', '.github', 'workflows', 'deploy.yml');
const text = readFileSync(path, 'utf8');
// `on` is a YAML 1.1 boolean key in some parsers; read it either way.
const wf = parse(text) as any;
const on = wf.on ?? wf[true as unknown as string];
const steps = Object.values<any>(wf.jobs).flatMap((j) => j.steps ?? []);

describe('deploy.yml', () => {
  it('triggers on tag v* and manual dispatch', () => {
    expect(on.push.tags).toContain('v*');
    expect(on).toHaveProperty('workflow_dispatch');
  });
  it('uses OIDC (id-token: write) and no AWS access-key secrets', () => {
    expect(wf.permissions['id-token']).toBe('write');
    expect(text).not.toMatch(/AWS_ACCESS_KEY_ID|AWS_SECRET_ACCESS_KEY|aws-access-key-id|aws-secret-access-key/i);
    expect(text).toMatch(/role-to-assume: \$\{\{ vars\.AWS_DEPLOY_ROLE_ARN \}\}/);
  });
  it('has an ECR scan gate that fails on CRITICAL', () => {
    const s = steps.find((x) => /scan gate/i.test(x.name ?? ''));
    expect(s).toBeDefined();
    expect(s.run).toContain('image-scan-complete');
    expect(s.run).toContain('CRITICAL');
  });
  it('builds linux/arm64 images', () => {
    expect(text).toContain('--platform linux/arm64');
  });
  it('runs migrations before the release, and rolls back on failure', () => {
    const names = steps.map((x) => x.name ?? '');
    const mig = names.findIndex((n) => /migrations/i.test(n));
    const rel = names.findIndex((n) => /^Release/i.test(n));
    const rb = steps.find((x) => /roll back/i.test(x.name ?? ''));
    expect(mig).toBeGreaterThanOrEqual(0);
    expect(rel).toBeGreaterThan(mig);
    expect(rb).toBeDefined();
    expect(rb.if).toContain('failure()');
    expect(rb.run).toContain('rollback');
  });
  it('invalidates only /index.html after a release build with check:dist', () => {
    expect(text).toContain('--paths /index.html');
    expect(text).toContain('check:dist');
  });
});
