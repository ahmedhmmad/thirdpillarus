import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const hasBash = spawnSync('bash', ['-c', 'true']).status === 0;
const posix = (p: string) => p.replace(/\\/g, '/').replace(/^([A-Za-z]):/, '/$1');
const SNAP = 'bms-staging-test-20270102-100000';

/** The stub keeps the database instances as files named by identifier, so a rename really moves one. */
function run(script: 'staging-snapshot.sh' | 'staging-restore.sh', args: string[] = [], env: Record<string, string> = {}, input = '') {
  const dir = mkdtempSync(join(tmpdir(), 'bms-rst-'));
  const bin = join(dir, 'bin');
  const dbs = join(dir, 'dbs');
  mkdirSync(bin);
  mkdirSync(dbs);
  writeFileSync(join(dbs, 'bms-staging-db'), 'original');
  const log = join(dir, 'calls.log');
  writeFileSync(log, '');
  const stub = (name: string, body: string) => {
    writeFileSync(join(bin, name), `#!/usr/bin/env bash\n${body}\n`);
    chmodSync(join(bin, name), 0o755);
  };
  stub('sleep', 'exit 0');
  stub('aws', `
echo "aws $*" | tr '\\n' ' ' >> "$CALLS"; echo >> "$CALLS"
val() { local want="$1"; shift; while [ $# -gt 0 ]; do [ "$1" != "$want" ] || { echo "$2"; return; }; shift; done; }
id="$(val --db-instance-identifier "$@")"
case "$1 $2" in
  "cloudformation describe-stacks") case "$*" in *HostInstanceId*) echo i-0abc123;; *) echo bms-staging-db;; esac ;;
  "ec2 describe-instances") echo "\${TAG_VALUE:-staging}" ;;
  "sts get-caller-identity") echo 123456789012 ;;
  "rds describe-db-snapshots") printf 'available\\t%s\\n' "\${SNAP_OF:-bms-staging-db}" ;;
  "rds describe-db-instances")
    [ -e "$DBS/$id" ] || { echo DBInstanceNotFound >&2; exit 254; }
    case "$*" in
      *DBInstanceStatus*) echo "\${DB_STATUS:-available}" ;;
      *VpcSecurityGroupId*) printf 'sg-1\\tsg-2\\n' ;;
      *EnabledCloudwatchLogsExports*) echo postgresql ;;
      *BackupRetentionPeriod*) echo 1 ;;
      *TagList*) echo '[{"Key":"k","Value":"v"}]' ;;
      *) echo value ;;
    esac ;;
  "rds restore-db-instance-from-db-snapshot") [ -z "\${FAIL_RESTORE:-}" ] || exit 1; echo restored > "$DBS/$id" ;;
  "rds restore-db-instance-to-point-in-time") echo restored > "$DBS/$(val --target-db-instance-identifier "$@")" ;;
  "rds modify-db-instance")
    new="$(val --new-db-instance-identifier "$@")"
    if [ -n "$new" ]; then
      case "$id" in *-new-*) [ -z "\${FAIL_SWAP:-}" ] || exit 1 ;; esac
      [ ! -e "$DBS/$new" ] || exit 1
      mv "$DBS/$id" "$DBS/$new"
    fi ;;
  "ssm send-command") echo cmd-1 ;;
  "ssm get-command-invocation") echo "\${SSM_STATUS:-Success}" ;;
esac
exit 0`);
  const r = spawnSync('bash', [posix(join(__dirname, '..', 'scripts', script)), ...args], {
    encoding: 'utf8', input,
    env: { ...process.env, AWS_REGION: 'eu-central-1', PATH: `${posix(bin)}:${process.env.PATH}`, CALLS: posix(log), DBS: posix(dbs), DB_TRIES: '3', ...env },
  });
  const serving = join(dbs, 'bms-staging-db');
  return { r, calls: readFileSync(log, 'utf8').trim().split('\n').filter(Boolean), serving: existsSync(serving) ? readFileSync(serving, 'utf8').trim() : null };
}
const at = (calls: string[], part: string) => calls.findIndex((c) => c.includes(part));
const CHANGES = /restore-db-instance|modify-db-instance|stop-instances|create-db-snapshot|delete-/;

describe.skipIf(!hasBash)('staging snapshot and restore', () => {
  it('snapshot: takes one, waits for it, prints its name', () => {
    const { r, calls } = run('staging-snapshot.sh');
    expect(r.status, r.stderr).toBe(0);
    expect(at(calls, 'create-db-snapshot')).toBeLessThan(at(calls, 'wait db-snapshot-available'));
    expect(r.stdout).toMatch(/snapshot ready: bms-staging-test-\d{8}-\d{6}/);
  });

  it('restore: new instance first, then the host stops, the names are swapped, the host starts and migrates', () => {
    const { r, calls, serving } = run('staging-restore.sh', [SNAP], { CONFIRM: 'restore' });
    expect(r.status, r.stderr).toBe(0);
    expect(serving).toBe('restored');
    const order = ['restore-db-instance-from-db-snapshot', 'ec2 stop-instances', '--new-db-instance-identifier bms-staging-db-old-', '--new-db-instance-identifier bms-staging-db ', 'ec2 start-instances', 'deploy.sh migrate'].map((p) => at(calls, p));
    expect(order.every((i) => i >= 0), String(order)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    const restore = calls[order[0]!]!;
    for (const part of ['--vpc-security-group-ids sg-1 sg-2', '--no-publicly-accessible', '--enable-cloudwatch-logs-exports postgresql', '"Key":"k"']) expect(restore).toContain(part);
    expect(calls.some((c) => c.includes('delete-'))).toBe(false); // the replaced database is kept
    expect(r.stdout).toContain('--skip-final-snapshot');
  });

  it('restore --at: to a moment', () => {
    const { r, calls, serving } = run('staging-restore.sh', ['--at', '2027-01-02T10:00:00Z'], { CONFIRM: 'restore' });
    expect(r.status, r.stderr).toBe(0);
    expect(serving).toBe('restored');
    expect(calls[at(calls, 'restore-db-instance-to-point-in-time')]).toContain('--restore-time 2027-01-02T10:00:00Z');
  });

  it('asks first: anything but "restore" changes nothing', () => {
    expect(run('staging-restore.sh', [SNAP], {}, 'yes\n').r.status).toBe(2);
    const { r, calls } = run('staging-restore.sh', [SNAP]);
    expect(r.status).toBe(2);
    expect(calls.some((c) => CHANGES.test(c))).toBe(false);
    expect(run('staging-restore.sh', [SNAP], {}, 'restore\n').serving).toBe('restored');
  });

  it('a restore that fails leaves the running system alone', () => {
    const { r, calls, serving } = run('staging-restore.sh', [SNAP], { CONFIRM: 'restore', FAIL_RESTORE: '1' });
    expect(r.status).not.toBe(0);
    expect(serving).toBe('original');
    expect(at(calls, 'stop-instances')).toBe(-1);
  });

  it('a swap that fails puts the previous database back and says how to start again', () => {
    const { r, serving } = run('staging-restore.sh', [SNAP], { CONFIRM: 'restore', FAIL_SWAP: '1' });
    expect(r.status).not.toBe(0);
    expect(serving).toBe('original');
    expect(r.stderr).toContain('staging-start.sh');
  });

  it('migrations that fail are reported, never as done', () => {
    const { r } = run('staging-restore.sh', [SNAP], { CONFIRM: 'restore', SSM_STATUS: 'Failed' });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain('FAILED');
    expect(r.stdout).not.toContain('done:');
  });

  it('without arguments only lists', () => {
    const { r, calls } = run('staging-restore.sh');
    expect(r.status, r.stderr).toBe(0);
    expect(calls.some((c) => CHANGES.test(c))).toBe(false);
  });

  it('refuses production, an untagged host, another name and another database\'s snapshot', () => {
    const cases: Array<[string[], Record<string, string>]> = [
      [[SNAP], { ENV_NAME: 'prod' }], [[SNAP], { TAG_VALUE: 'prod' }], [['bms-prod-pre-migrate-1'], {}], [['--at', 'yesterday'], {}], [[SNAP], { SNAP_OF: 'bms-prod-db' }],
    ];
    for (const [args, env] of cases) {
      const { r, calls } = run('staging-restore.sh', args, { CONFIRM: 'restore', ...env });
      expect(r.status, args.join(' ')).toBe(2);
      expect(calls.some((c) => CHANGES.test(c))).toBe(false);
    }
    const s = run('staging-snapshot.sh', [], { ENV_NAME: 'prod' });
    expect(s.r.status).toBe(2);
    expect(s.calls).toHaveLength(0);
  });
});
