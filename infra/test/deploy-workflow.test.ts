import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

const path = join(__dirname, '..', '..', '.github', 'workflows', 'deploy.yml');
const text = readFileSync(path, 'utf8');
// `on` is a YAML 1.1 boolean key in some parsers; read it either way.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const wf = parse(text) as any;
const on = wf.on ?? wf[true as unknown as string];
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const steps = Object.values<any>(wf.jobs).flatMap((j) => j.steps ?? []);

describe('deploy.yml', () => {
  it('runs by hand only: no tag or push deploy', () => {
    expect(on).toHaveProperty('workflow_dispatch');
    expect(on).not.toHaveProperty('push');
  });
  it('checks the environment settings before anything is built', () => {
    const s = wf.jobs.images.steps;
    const check = s.findIndex((x: { run?: string }) => x.run === 'infra/scripts/check-deploy-vars.sh');
    expect(check).toBe(1); // right after the checkout
    const wanted = readFileSync(join(__dirname, '..', 'scripts', 'check-deploy-vars.sh'), 'utf8').match(/for v in ([^;]+);/)![1]!.replace(/\\/g, '').trim().split(/\s+/);
    for (const v of wanted) expect(s[check].env[v]).toBe(`\${{ vars.${v} }}`);
    // Every variable the workflow uses is checked.
    for (const [, v] of text.matchAll(/\{\{ vars\.(\w+)/g)) expect(wanted).toContain(v);
  });
  it('snapshots the prod database before migrating', () => {
    const names = wf.jobs.deploy.steps.map((s: { name?: string }) => s.name ?? '');
    const snap = names.findIndex((n: string) => /snapshot/i.test(n));
    expect(snap).toBeGreaterThan(-1);
    expect(snap).toBeLessThan(names.findIndex((n: string) => /migrations/i.test(n)));
    const s = wf.jobs.deploy.steps[snap];
    expect(s.if).toContain("== 'prod'");
    expect(s.run).toContain('create-db-snapshot');
    expect(s.run).toContain('wait db-snapshot-available');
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
  it('retries the scan waiter (the scan record can lag the push)', () => {
    const s = steps.find((x) => /scan gate/i.test(x.name ?? ''));
    expect(s.run).toMatch(/for i in [\d ]+; do\s+aws ecr wait image-scan-complete[^\n]*&& break/);
  });
  // The findings come in pages: without --no-paginate the CLI prints the query once per page ("2" and "None" on two lines).
  const gate = (crit: string) => {
    const s = steps.find((x) => /scan gate/i.test(x.name ?? ''));
    const fake = `aws() { case "$*" in *image-scan-complete*) ;; *--no-paginate*) echo "$CRIT" ;; *) printf '%s\\nNone\\n' "$CRIT" ;; esac; }\n`;
    try {
      const out = execFileSync('bash', ['-e', '-s'], { input: fake + s.run, env: { ...process.env, CRIT: crit, ENV_NAME: 'staging', TAG: 't' }, encoding: 'utf8', stdio: 'pipe' });
      return { ok: true, out };
    } catch (e) {
      const x = e as { stdout: string; stderr: string };
      return { ok: false, out: x.stdout + x.stderr };
    }
  };
  it('lets clean images through, also when the findings have several pages', () => {
    expect(gate('None')).toMatchObject({ ok: true });
    expect(gate('0')).toMatchObject({ ok: true });
  });
  it('refuses critical findings, and an answer it cannot read', () => {
    const bad = gate('2');
    expect(bad.ok).toBe(false);
    expect(bad.out).toContain('worker: 2 CRITICAL findings');
    expect(bad.out).toContain('refusing to deploy');
    expect(gate('').ok).toBe(false);
    expect(gate('garbage').ok).toBe(false);
  });
  it('removes perl from both images: nothing needs it, and its findings have no fix in Debian', () => {
    const df = readFileSync(join(__dirname, '..', 'docker', 'Dockerfile'), 'utf8');
    const last = df.slice(df.lastIndexOf('\nFROM '));
    const purge = last.search(/^RUN dpkg --purge --force-remove-essential perl-base$/m); // a line of its own: for every APP
    expect(purge).toBeGreaterThan(last.indexOf('apt-get install')); // packages are set up before it goes
  });
  it('commits the shell scripts as executable (the runner calls them directly)', () => {
    const out = execFileSync('git', ['ls-files', '-s', '--', 'infra/scripts/*.sh'], {
      cwd: join(__dirname, '..', '..'),
      encoding: 'utf8',
    });
    const lines = out.trim().split('\n');
    expect(lines.length).toBeGreaterThan(0);
    for (const l of lines) expect(l, l).toMatch(/^100755 /);
  });
  it('pushes plain image manifests (no provenance/SBOM index), so ECR basic scanning can scan the tag', () => {
    const s = steps.find((x) => /build and push/i.test(x.name ?? ''));
    expect(s.run).toContain('--provenance=false');
    expect(s.run).toContain('--sbom=false');
  });
  it('builds linux/arm64 images', () => {
    expect(text).toContain('--platform linux/arm64');
  });
  it('runs migrations before the release; rollback is only in deploy.sh (single path)', () => {
    const names = steps.map((x) => x.name ?? '');
    const mig = names.findIndex((n) => /migrations/i.test(n));
    const rel = names.findIndex((n) => /^Release/i.test(n));
    expect(mig).toBeGreaterThanOrEqual(0);
    expect(rel).toBeGreaterThan(mig);
    expect(steps.find((x) => /roll back/i.test(x.name ?? ''))).toBeUndefined();
    expect(text).not.toMatch(/ssm-run\.sh[^\n]* rollback/);
    expect(readFileSync(join(__dirname, '..', 'scripts', 'deploy.sh'), 'utf8')).toMatch(/restoring/);
  });
  it('does not interpolate github context inside run scripts (inputs go through env)', () => {
    for (const s of steps) if (s.run) expect(s.run).not.toMatch(/\$\{\{/);
  });
  it('restricts prod dispatch to main', () => {
    expect(text).toContain('prod can only be dispatched from main');
  });
  it('invalidates only /index.html after a release build with check:dist', () => {
    expect(text).toContain('--paths /index.html');
    expect(text).toContain('check:dist');
  });
});

describe('renew-origin-cert.yml', () => {
  const rtext = readFileSync(join(__dirname, '..', '..', '.github', 'workflows', 'renew-origin-cert.yml'), 'utf8');
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const r = parse(rtext) as any;
  const ron = r.on ?? r[true as unknown as string];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const rsteps: any[] = r.jobs.renew.steps;
  it('runs weekly and on demand, in the GitHub environment, with OIDC only', () => {
    expect(ron.schedule[0].cron).toMatch(/^\S+ \S+ \* \* 1$/);
    expect(ron.workflow_dispatch.inputs.force.type).toBe('boolean');
    expect(r.permissions['id-token']).toBe('write');
    expect(r.jobs.renew.environment).toBe("${{ matrix.target == 'prod' && 'prod-cert' || 'staging' }}");
    expect(rtext).not.toMatch(/AWS_ACCESS_KEY_ID|AWS_SECRET_ACCESS_KEY/i);
    expect(rtext).toMatch(/role-to-assume: \$\{\{ vars\.AWS_DEPLOY_ROLE_ARN \}\}/);
  });
  it('shares the deploy concurrency group, so Caddy is never reloaded during a release', () => {
    expect(r.jobs.renew.concurrency.group).toBe('deploy-${{ matrix.target }}');
    expect(r.jobs.renew.concurrency['cancel-in-progress']).toBe(false);
    expect(wf.concurrency.group).toMatch(/^deploy-\$\{\{/);
  });
  it('renews prod on schedule only when switched on, and never in the environment that waits for approval', () => {
    const m: string = r.jobs.renew.strategy.matrix.target;
    expect(m).toContain("vars.PROD_CERT_RENEWAL == 'on'");
    expect(m).toContain('["staging"]');
    expect(r.jobs.renew.strategy['fail-fast']).toBe(false);
    expect(rtext).not.toMatch(/environment: .*'prod'\s*\}\}/);
  });
  it('installs a pinned, checksum-verified lego and passes the Cloudflare token only to the renew step', () => {
    expect(r.env.LEGO_SHA256).toMatch(/^[0-9a-f]{64}$/);
    const install = rsteps.find((s) => /install lego/i.test(s.name ?? ''));
    expect(install.run).toContain('sha256sum -c -');
    const withToken = rsteps.filter((s) => JSON.stringify(s).includes('CLOUDFLARE_DNS_API_TOKEN'));
    expect(withToken.map((s) => s.name)).toEqual(['Renew if due']);
    expect(withToken[0].run).toBe('infra/scripts/renew-origin-cert.sh');
  });
});
