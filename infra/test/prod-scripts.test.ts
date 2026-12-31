import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const scripts = join(__dirname, '..', 'scripts');
const hasBash = spawnSync('bash', ['-c', 'true']).status === 0;
const posix = (p: string) => p.replace(/\\/g, '/').replace(/^([A-Za-z]):/, '/$1');
const ACCOUNT = '222222222222';
const SETTINGS = [
  '# comment', `account=${ACCOUNT}`, 'region=eu-central-1', 'originDomain=origin-prod.example.org', 'appDomain=app.example.org', 'appCertificateArn=arn:cert', 'sesDomain=example.org',
  'alertEmail=ops@example.org,two@example.org', 'githubRepo=owner@1/repo@2', 'hostAmiId=ami-0123456789abcdef0', 'enableMalwareProtection=true', 'emailFrom=',
];

/** Every answer of a finished production; a test overrides the ones it is about. Keys are the start of the aws command line. */
const READY: Record<string, string> = {
  'sts get-caller-identity': ACCOUNT,
  'cloudformation describe-stacks --stack-name bms-staging-data': '!error',
  'cloudformation describe-stacks --region': 'CREATE_COMPLETE',
  'cloudformation describe-stacks --stack-name bms-prod-compute --query Stacks[0].Outputs[?OutputKey==\'HostPublicIp\']': '192.0.2.10',
  'cloudformation describe-stacks --stack-name bms-prod-data --query Stacks[0].Outputs[?OutputKey==\'AuditBucketName\']': 'bms-prod-data-audit',
  'cloudformation describe-stacks --stack-name bms-prod-': 'out-value',
  'acm describe-certificate': 'ISSUED',
  'cloudfront get-distribution': 'app.example.org',
  'sesv2 get-email-identity': 'True',
  'sesv2 get-account': 'True',
  'cognito-idp describe-user-pool': 'DEVELOPER',
  'ssm describe-parameters': ['origin-secret', 'id-hmac-key', 'public-rate-key', 'db/api-password', 'db/worker-password', 'db/migrator-password', 'db/boss-password',
    'field-signing-key', 'origin-tls/cert', 'origin-tls/key', 'db/host', 'cognito/user-pool-id', 'cognito/client-id', 'cognito/field-client-id', 'audit-bucket',
    'files-bucket', 'email-from', 'messaging-key-alias', 'id-number-key-id', 'app-base-url', 'origin-protocol', 'origin-domain'].map((p) => `/bms/${p}`).join('\\t'),
  'ssm get-parameter --name /bms/app-base-url': 'https://app.example.org',
  'ssm get-parameter --name /bms/origin-protocol': 'https',
  'ssm get-parameter --name /bms/origin-domain': 'origin-prod.example.org',
  'ssm get-parameter': '!error',
  'rds describe-db-instances --db-instance-identifier out-value --query DBInstances[0].[': 'True\\t14\\tFalse',
  'rds describe-db-instances': 'db.internal',
  'backup list-recovery-points': '3',
  'guardduty list-malware-protection-plans': 'plan-1',
  'guardduty get-malware-protection-plan': 'ACTIVE',
  'sns list-topics': 'arn:topic',
  'sns list-subscriptions-by-topic': 'arn:sub1\\tarn:sub2',
  'budgets describe-budgets': '1',
  'ssm describe-instance-information': 'Online',
};

function sandbox(opts: { answers?: Record<string, string>; settings?: string[]; httpCode?: string; originIp?: string; region?: string } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'bms-prod-'));
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  const log = join(dir, 'calls.log');
  writeFileSync(log, '');
  writeFileSync(join(dir, 'prod.env'), (opts.settings ?? SETTINGS).join('\r\n')); // as Notepad saves it
  // First match wins: overrides, then READY in its order.
  writeFileSync(join(dir, 'answers'), Object.entries({ ...opts.answers, ...Object.fromEntries(Object.entries(READY).filter(([k]) => !(k in (opts.answers ?? {})))) }).map(([k, v]) => `${k}|${v}`).join('\n') + '\n');
  const stub = (name: string, body: string) => {
    writeFileSync(join(bin, name), `#!/usr/bin/env bash\n${body}\n`);
    chmodSync(join(bin, name), 0o755);
  };
  stub('aws', `
echo "aws $*" >> "$CALLS"
while IFS='|' read -r k v; do
  case "$*" in "$k"*)
    [ "$v" = '!exists' ] && { echo "An error occurred (ParameterAlreadyExists)" >&2; exit 254; }
    [ "$v" = '!error' ] && { echo "An error occurred (Other)" >&2; exit 254; }
    printf '%b\\n' "$v"; exit 0 ;;
  esac
done < "$ANSWERS"
exit 0`);
  stub('npx', 'echo "npx $*" >> "$CALLS"');
  stub('node', 'if [ -n "${SCRIPT:-}" ]; then printf "%s" "$SCRIPT"; else echo "$ORIGIN_IP"; fi'); // SCRIPT: ssm-run.sh's command for the server
  stub('curl', 'printf "%s" "$HTTP_CODE"');
  stub('gh', 'exit 1');
  const run = (script: string, ...args: string[]) =>
    spawnSync('bash', [posix(join(scripts, script)), ...args], {
      encoding: 'utf8',
      env: {
        ...process.env, AWS_REGION: opts.region ?? 'eu-central-1', PATH: `${posix(bin)}:${process.env.PATH}`, CALLS: posix(log), ANSWERS: posix(join(dir, 'answers')),
        BMS_PROD_FILE: posix(join(dir, 'prod.env')), HTTP_CODE: opts.httpCode ?? '401', ORIGIN_IP: opts.originIp ?? '192.0.2.10',
      },
    });
  return { run, log: () => readFileSync(log, 'utf8') };
}

describe.skipIf(!hasBash)('production operator scripts', () => {
  it.each([['prod-cdk.sh', ['deploy', 'network']], ['prod-params.sh', []], ['prod-preflight.sh', []]] as const)('%s refuses another account, before doing anything', (script, args) => {
    const s = sandbox({ answers: { 'sts get-caller-identity': '111111111111' } });
    const r = s.run(script, ...args);
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/not the production account.*Choose the production profile/);
    expect(s.log().trim().split('\n')).toHaveLength(1);
  });
  it('refuses to put production into the account that holds staging', () => {
    const s = sandbox({ answers: { 'cloudformation describe-stacks --stack-name bms-staging-data': 'exists' } });
    const r = s.run('prod-cdk.sh', 'deploy', 'network');
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('Production needs an account of its own');
    expect(s.log()).not.toContain('npx');
  });
  it('names a bad line of the settings file without printing its value', () => {
    const r = sandbox({ settings: [`account=${ACCOUNT}`, 'region=eu-central-1', 'alertEmail=a@b.c d@e.f'] }).run('prod-cdk.sh', 'deploy', 'network');
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("'alertEmail'");
    expect(r.stderr).not.toContain('a@b.c');
  });

  it('takes the region from the settings file, whatever the shell says, and refuses a missing one', () => {
    const s = sandbox({ region: 'us-east-1' });
    expect(s.run('prod-preflight.sh').status).toBe(0);
    expect(s.log()).toContain('describe-stacks --region eu-central-1 --stack-name bms-prod-data');
    expect(s.log()).toContain('describe-stacks --region eu-west-1 --stack-name bms-prod-backup-dr');
    expect(s.log()).toContain('acm describe-certificate --region us-east-1'); // CloudFront's certificate stays there
    const none = sandbox({ settings: [`account=${ACCOUNT}`] });
    const r = none.run('prod-cdk.sh', 'deploy', 'network');
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('region must be eu-central-1 or us-east-1');
    expect(none.log()).toBe('');
  });
  it('prod-cdk passes every setting to every deploy, one stack at a time', () => {
    const s = sandbox();
    expect(s.run('prod-cdk.sh', 'deploy', 'network', 'data').status).toBe(0);
    const calls = s.log().split('\n').filter((l) => l.startsWith('npx'));
    expect(calls).toHaveLength(2);
    expect(calls[0]).toMatch(/^npx cdk deploy -e bms-prod-network -c env=prod -c account=222222222222 -c region=eu-central-1 /);
    expect(calls[1]).toContain('-e bms-prod-data');
    for (const l of SETTINGS.slice(1, -1)) for (const c of calls) expect(c).toContain(`-c ${l}`);
    expect(calls[0]).not.toContain('emailFrom'); // empty: not passed
    expect(calls.join()).not.toMatch(/require-approval/);
  });
  it('prod-cdk refuses unknown stacks and commands', () => {
    const s = sandbox();
    expect(s.run('prod-cdk.sh', 'deploy', 'bms-staging-data').status).toBe(2);
    expect(s.run('prod-cdk.sh', 'destroy', 'data').status).toBe(2);
    expect(s.log()).not.toContain('npx');
  });

  it('prod-cdk deploys the vault of the backup account only once that account is known', () => {
    const none = sandbox();
    const r = none.run('prod-cdk.sh', 'deploy', 'backup-account');
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('backupAccountId');
    expect(none.log()).not.toContain('npx');
    const s = sandbox({ settings: [...SETTINGS, 'backupAccountId=333333333333'] });
    expect(s.run('prod-cdk.sh', 'deploy', 'backup-account').status).toBe(0);
    expect(s.log()).toContain('-e bms-backup-account-vault ');
  });
  it('every step the scripts point to exists in the runbook', () => {
    const runbook = readFileSync(join(__dirname, '..', '..', 'docs', 'runbooks', 'production-launch.md'), 'utf8');
    const steps = ['scripts/prod-lib.sh', 'scripts/prod-preflight.sh', 'prod.env.example']
      .flatMap((f) => [...readFileSync(join(__dirname, '..', f), 'utf8').matchAll(/step (\d\.\d)/g)].map((m) => m[1]!));
    expect(steps.length).toBeGreaterThan(10);
    for (const step of new Set(steps)) expect(runbook, step).toMatch(new RegExp(`^(### |- \\*\\*)${step.replace('.', '\\.')} `, 'm'));
  });

  it('prod-params writes the settings from the stacks and leaves an existing database address alone', () => {
    const s = sandbox({ answers: { 'ssm get-parameter --name /bms/db/host': 'exists' } });
    const r = s.run('prod-params.sh');
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain('kept /bms/db/host');
    expect(s.log()).not.toMatch(/put-parameter.*\/bms\/db\/host/);
    expect(s.log()).toContain('--name /bms/app-base-url --value https://app.example.org');
    expect(s.log()).toContain('--name /bms/email-from --value no-reply@example.org');
    expect(s.log()).not.toMatch(/twilio|SecureString/);
    const fresh = sandbox();
    expect(fresh.run('prod-params.sh').status).toBe(0);
    expect(fresh.log()).toContain('--name /bms/db/host --value db.internal');
  });
  it('prod-params writes nothing while a stack is missing', () => {
    const s = sandbox({ answers: { "cloudformation describe-stacks --stack-name bms-prod-identity": '!error' } });
    const r = s.run('prod-params.sh');
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('bms-prod-identity');
    expect(s.log()).not.toContain('put-parameter');
  });

  it('preflight passes on a finished production, only reads, and never asks for a decrypted value', () => {
    const s = sandbox();
    const r = s.run('prod-preflight.sh');
    expect(r.stdout).not.toContain('FAIL');
    expect(r.status, r.stdout + r.stderr).toBe(0);
    for (const l of s.log().trim().split('\n')) expect(l).toMatch(/^aws \S+ (describe|get|list)-/);
    expect(s.log()).not.toContain('with-decryption');
    expect(s.log()).not.toMatch(/get-parameter --name \/bms\/(origin-secret|id-hmac|public-rate|db\/.*password|field-signing|origin-tls|twilio\/|turnstile\/)/);
  });
  it.each([
    ['a stack is missing', { answers: { 'cloudformation describe-stacks --region eu-west-1': '!error' } }, /FAIL {2}bms-prod-backup-dr is not deployed -> step/],
    ['the origin name points elsewhere', { originIp: '192.0.2.99' }, /FAIL {2}origin-prod\.example\.org does not point to the server/],
    ['the app does not answer', { httpCode: '502' }, /FAIL .*answered 502 instead of 401/],
    ['Cognito uses the default sender', { answers: { 'cognito-idp describe-user-pool': 'COGNITO_DEFAULT' } }, /FAIL .*does not send through SES/],
    ['an alarm address is unconfirmed', { answers: { 'sns list-subscriptions-by-topic': 'arn:sub1\\tPendingConfirmation' } }, /FAIL .*has not confirmed/],
    ['a secret is missing', { answers: { 'ssm describe-parameters': '/bms/origin-secret' } }, /FAIL {2}\/bms\/field-signing-key does not exist/],
    ['staging would receive the cookies', { answers: { 'ssm describe-parameters': '/bms/cookie-domain' } }, /FAIL {2}\/bms\/cookie-domain exists/],
    ['the database is unprotected', { answers: { 'rds describe-db-instances --db-instance-identifier out-value --query DBInstances[0].[': 'False\\t14\\tFalse' } }, /FAIL {2}database protection/],
    ['the first-deploy mail exception is still there', { settings: [...SETTINGS, 'sesCognito=false'] }, /FAIL .*sesCognito=false/],
    ['malware scanning is switched on in the file but not deployed', { answers: { 'guardduty list-malware-protection-plans': 'None', 'guardduty get-malware-protection-plan': '!error' } }, /FAIL {2}the malware scan of uploads is not active/],
    ['the malware scan reports a problem', { answers: { 'guardduty get-malware-protection-plan': 'WARNING' } }, /FAIL {2}the malware scan of uploads is not active/],
    ['malware scanning is off', { settings: SETTINGS.filter((l) => !l.startsWith('enableMalware')) }, /FAIL .*not scanned for malware/],
  ] as const)('preflight fails when %s', (_, opts, line) => {
    const r = sandbox(opts as Parameters<typeof sandbox>[0]).run('prod-preflight.sh');
    expect(r.stdout).toMatch(line);
    expect(r.status).toBe(1);
  });
  it('preflight points out live messaging without calling it a fault', () => {
    const r = sandbox({ answers: { 'ssm get-parameter --name /bms/twilio-mode': 'live' } }).run('prod-preflight.sh');
    expect(r.stdout).toMatch(/note .*twilio-mode is live/);
    expect(r.status).toBe(0);
  });

  it('seed-params goes on after a secret that exists (the edge stack creates the first one) and prints no value', () => {
    const s = sandbox({ answers: { 'ssm put-parameter --region eu-central-1 --type SecureString --name /bms/origin-secret': '!exists' } });
    const r = s.run('seed-params.sh');
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain('kept    /bms/origin-secret');
    expect(r.stdout).toContain('created /bms/public-rate-key');
    expect(r.stdout).toContain('created /bms/db/boss-password');
    expect(r.stdout + r.stderr).not.toMatch(/[0-9a-f]{32}/);
    expect(s.log()).not.toMatch(/[0-9a-f]{32}/); // nor on a command line, which other programs on the computer can read
    expect(s.log().match(/--value file:\/\//g)).toHaveLength(7);
    expect(s.log().match(/--no-overwrite/g)).toHaveLength(7);
  });
  it.each(['seed-params.sh', 'staging-stop.sh', 'render-env.sh'])('%s does nothing without a region', (script) => {
    const s = sandbox({ region: '' });
    const r = s.run(script);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain('set AWS_REGION');
    expect(s.log()).toBe('');
  });
  it('seed-params stops on any other error', () => {
    const r = sandbox({ answers: { 'ssm put-parameter --region eu-central-1 --type SecureString --name /bms/id-hmac-key': '!error' } }).run('seed-params.sh');
    expect(r.status).not.toBe(0);
    expect(r.stdout).not.toContain('api-password');
  });
});

describe.skipIf(!hasBash)('check-deploy-vars.sh', () => {
  const vars = {
    ENV_NAME: 'prod', AWS_REGION: 'eu-central-1', AWS_DEPLOY_ROLE_ARN: 'arn:aws:iam::222222222222:role/bms-prod-github-deploy', INSTANCE_ID: 'i-1', DB_INSTANCE_ID: 'bms-prod-data-db',
    WEB_BUCKET: 'bms-prod-edge-web', DISTRIBUTION_ID: 'E1', VITE_COGNITO_USER_POOL_ID: 'p', VITE_COGNITO_CLIENT_ID: 'c', VITE_COGNITO_DOMAIN: 'd', VITE_COGNITO_REGION: 'eu-central-1',
  };
  const run = (over: Record<string, string> = {}) => spawnSync('bash', [posix(join(scripts, 'check-deploy-vars.sh'))], { encoding: 'utf8', env: { ...process.env, ...vars, ...over } });
  it('accepts a complete environment', () => expect(run().status).toBe(0));
  it('names every missing variable and who adds it', () => {
    const r = run({ DB_INSTANCE_ID: '', VITE_COGNITO_DOMAIN: '' });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('DB_INSTANCE_ID VITE_COGNITO_DOMAIN');
    expect(r.stderr).toContain('The repository owner adds them');
  });
  it('catches values copied from the other environment, without printing them', () => {
    const r = run({ WEB_BUCKET: 'bms-staging-edge-web' });
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/Not from the 'prod' environment: WEB_BUCKET\./);
    expect(r.stderr).not.toContain('bms-staging-edge-web');
  });
  it('catches a region left over from before a move', () => {
    const r = run({ AWS_REGION: 'us-east-1' });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("AWS_REGION and VITE_COGNITO_REGION of 'prod' differ");
  });
  it('staging takes no snapshot, so it can do without the database name', () => {
    expect(run({ ENV_NAME: 'staging', DB_INSTANCE_ID: '', AWS_DEPLOY_ROLE_ARN: 'r/bms-staging-github-deploy', WEB_BUCKET: 'bms-staging-x' }).status).toBe(0);
  });
});

describe.skipIf(!hasBash)('ssm-run.sh with the fixed certificate command', () => {
  const run = (sub: string, doc?: string) => {
    const s = sandbox({ answers: { 'ssm send-command': 'cmd-1', 'ssm get-command-invocation': 'Success' } });
    const r = s.run('ssm-run.sh', 'i-0123456789abcdef0', sub);
    return { r, log: s.log(), doc };
  };
  it('sends only the document, with no parameters and no script', () => {
    process.env.TLS_RELOAD_DOCUMENT = 'bms-prod-tls-reload';
    Object.assign(process.env, { REGISTRY: 'r/bms/prod', ENV_NAME: 'prod', TAG: 'tls-reload' });
    try {
      const { r, log } = run('tls-reload');
      expect(r.status, r.stderr).toBe(0);
      expect(log).toMatch(/send-command .*--document-name bms-prod-tls-reload .*--parameters \{\}/);
      expect(log).not.toContain('AWS-RunShellScript');
      // A release never goes through it.
      const release = run('release').log;
      expect(release).toContain('AWS-RunShellScript');
      expect(release).toContain("AWS_REGION='eu-central-1'"); // the server is told where it lives
    } finally {
      for (const k of ['TLS_RELOAD_DOCUMENT', 'REGISTRY', 'ENV_NAME', 'TAG']) delete process.env[k];
    }
  });
});
