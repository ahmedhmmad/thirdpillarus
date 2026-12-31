import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const hasBash = spawnSync('bash', ['-c', 'true']).status === 0;
const posix = (p: string) => p.replace(/\\/g, '/').replace(/^([A-Za-z]):/, '/$1');

function run(script: 'staging-stop.sh' | 'staging-start.sh', env: Record<string, string> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'bms-stg-'));
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  const log = join(dir, 'calls.log');
  writeFileSync(log, '');
  const stub = (name: string, body: string) => {
    writeFileSync(join(bin, name), `#!/usr/bin/env bash\n${body}\n`);
    chmodSync(join(bin, name), 0o755);
  };
  stub('sleep', 'exit 0');
  stub('python3', 'echo "{}"');
  stub('aws', `
echo "aws $1 $2" >> "$CALLS"
case "$1 $2" in
  "cloudformation describe-stacks") case "$*" in *HostInstanceId*) echo i-0abc123;; *) echo bms-staging-db;; esac ;;
  "ec2 describe-instances") echo "\${TAG_VALUE:-staging}" ;;
  "rds describe-db-instances")
    if [ -n "\${DB_SEQ:-}" ]; then n=$(grep -c 'rds describe-db-instances' "$CALLS"); set -- $DB_SEQ; shift $((n - 1)); echo "\${1:-stopped}"; else echo "\${DB_STATUS:-available}"; fi ;;
  "ssm send-command") echo cmd-1 ;;
  "ssm get-command-invocation") echo Success ;;
esac
exit 0`);
  const r = spawnSync('bash', [posix(join(__dirname, '..', 'scripts', script))], {
    encoding: 'utf8',
    env: { ...process.env, AWS_REGION: 'us-east-1', PATH: `${posix(bin)}:${process.env.PATH}`, CALLS: posix(log), ...env },
  });
  return { r, calls: readFileSync(log, 'utf8').trim().split('\n').filter(Boolean) };
}

describe.skipIf(!hasBash)('staging stop/start', () => {
  it('stop: EC2 first, then RDS, ids from stack outputs', () => {
    const { r, calls } = run('staging-stop.sh');
    expect(r.status, r.stderr).toBe(0);
    const i = (c: string) => calls.indexOf(c);
    expect(i('aws ec2 stop-instances')).toBeGreaterThan(-1);
    expect(i('aws ec2 stop-instances')).toBeLessThan(i('aws rds stop-db-instance'));
    expect(calls.filter((c) => c === 'aws cloudformation describe-stacks')).toHaveLength(2);
  });

  it('start: RDS, wait available, then EC2, then health via SSM', () => {
    const { r, calls } = run('staging-start.sh', { DB_STATUS: 'stopped' });
    expect(r.status, r.stderr).toBe(0);
    const i = (c: string) => calls.indexOf(c);
    expect(i('aws rds start-db-instance')).toBeLessThan(i('aws rds wait'));
    expect(i('aws rds wait')).toBeLessThan(i('aws ec2 start-instances'));
    expect(i('aws ec2 start-instances')).toBeLessThan(i('aws ssm send-command'));
  });

  it('start: RDS stopping -> waits for stopped, then starts and waits for available', () => {
    const { r, calls } = run('staging-start.sh', { DB_SEQ: 'stopping stopping stopped' });
    expect(r.status, r.stderr).toBe(0);
    expect(calls.filter((c) => c === 'aws rds describe-db-instances')).toHaveLength(3);
    const i = (c: string) => calls.indexOf(c);
    expect(calls.lastIndexOf('aws rds describe-db-instances')).toBeLessThan(i('aws rds start-db-instance'));
    expect(i('aws rds start-db-instance')).toBeLessThan(i('aws rds wait'));
  });

  it('refuses prod', () => {
    for (const s of ['staging-stop.sh', 'staging-start.sh'] as const) {
      const { r, calls } = run(s, { ENV_NAME: 'prod' });
      expect(r.status).toBe(2);
      expect(calls).toHaveLength(0);
    }
  });

  it('refuses an instance not tagged as staging', () => {
    const { r, calls } = run('staging-stop.sh', { TAG_VALUE: 'prod' });
    expect(r.status).toBe(2);
    expect(calls).not.toContain('aws ec2 stop-instances');
  });
});
