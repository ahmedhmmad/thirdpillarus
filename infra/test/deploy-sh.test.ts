import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const script = join(__dirname, '..', 'scripts', 'deploy.sh');
const hasBash = spawnSync('bash', ['-c', 'true']).status === 0;
const posix = (p: string) => p.replace(/\\/g, '/').replace(/^([A-Za-z]):/, '/$1');

function sandbox(opts: { healthyTag: string; currentTag?: string; migrateFails?: boolean; images?: string; unhealthyAfterUp?: boolean }) {
  const dir = mkdtempSync(join(tmpdir(), 'bms-deploy-'));
  const bms = join(dir, 'bms');
  const bin = join(dir, 'bin');
  mkdirSync(join(bms, 'scripts'), { recursive: true });
  mkdirSync(bin);
  const log = join(dir, 'calls.log');
  writeFileSync(log, '');
  const stub = (name: string, body: string) => {
    writeFileSync(join(bin, name), `#!/usr/bin/env bash\n${body}\n`);
    chmodSync(join(bin, name), 0o755);
  };
  writeFileSync(join(bms, 'scripts', 'render-env.sh'), '#!/usr/bin/env bash\nexit 0\n');
  chmodSync(join(bms, 'scripts', 'render-env.sh'), 0o755);
  if (opts.currentTag) writeFileSync(join(bms, 'current-tag'), opts.currentTag + '\n');
  stub('sleep', 'exit 0');
  stub('aws', 'echo "aws $*" >> "$CALLS"; echo stub-value');
  stub('python3', 'echo encoded');
  stub('docker', `
echo "docker TAG=\${TAG:-} $*" >> "$CALLS"
if [ "$1" = login ]; then cat >/dev/null; fi
if [ "$1" = images ]; then printf '%b' "\${IMAGES:-}"; exit 0; fi
if [ "$1" = compose ] && [ "$2" = exec ]; then
  if [ "$BREAKS" = 1 ] && grep -q 'compose up' "$CALLS"; then exit 1; fi
  [ "\${TAG:-}" = "$HEALTHY_TAG" ]; exit $?; fi
if [ "$1" = run ]; then
  prev=""; for a in "$@"; do [ "$prev" = --env-file ] && sed 's/^/ENVFILE /' "$a" >> "$CALLS"; prev="$a"; done
  [ "$MIGRATE_FAILS" = 1 ] && exit 1
fi
exit 0`);
  const run = (sub: string, tag: string) =>
    spawnSync('bash', [posix(script), sub], {
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${posix(bin)}:${process.env.PATH}`,
        BMS_DIR: posix(bms),
        CALLS: posix(log),
        REGISTRY: '123456789012.dkr.ecr.us-east-1.amazonaws.com/bms/prod',
        ENV_NAME: 'prod',
        AWS_REGION: 'us-east-1',
        TAG: tag,
        HEALTHY_TAG: opts.healthyTag,
        MIGRATE_FAILS: opts.migrateFails ? '1' : '0',
        HEALTH_TRIES: '2',
        IMAGES: opts.images ?? '',
        BREAKS: opts.unhealthyAfterUp ? '1' : '0',
      },
    });
  return { run, log: () => readFileSync(log, 'utf8'), current: () => (existsSync(join(bms, 'current-tag')) ? readFileSync(join(bms, 'current-tag'), 'utf8').trim() : null) };
}

describe.skipIf(!hasBash)('deploy.sh', () => {
  const R = '123456789012.dkr.ecr.us-east-1.amazonaws.com/bms/prod';
  const imgs = ['api:v3', 'worker:v3', 'api:v2', 'worker:v2', 'api:v1', 'worker:v1'].map((x) => `${R}/${x}\n`).join('') + 'caddy:2-alpine\npostgres:16\n' + `${R}/worker:<none>\n`;

  it('healthy release: removes this project\'s images except the new and previous tags, then prunes dangling only', () => {
    const s = sandbox({ healthyTag: 'v3', currentTag: 'v2', images: imgs });
    const r = s.run('release', 'v3');
    expect(r.status).toBe(0);
    const rmi = s.log().split('\n').filter((l) => l.includes(' rmi '));
    expect(rmi.map((l) => l.split(' rmi ')[1]).sort()).toEqual([`${R}/api:v1`, `${R}/worker:v1`]);
    expect(s.log()).toMatch(/docker TAG=v3 image prune -f/);
    expect(s.log()).not.toMatch(/prune -a|--all/);
    expect(r.stdout).toContain('"event":"deploy_image_cleanup"');
    expect(r.stdout).not.toContain('"alert"');
  });

  it('failed release: no image is removed (rollback path intact)', () => {
    const s = sandbox({ healthyTag: 'v2', currentTag: 'v2', images: imgs });
    expect(s.run('release', 'v3').status).not.toBe(0);
    expect(s.log()).not.toMatch(/ rmi | image prune/);
  });

  it('failed health check: previous tag restored once, current-tag unchanged, exit non-zero', () => {
    const s = sandbox({ healthyTag: 'v1', currentTag: 'v1' });
    const r = s.run('release', 'v2');
    expect(r.status).not.toBe(0);
    const ups = s.log().split('\n').filter((l) => l.includes('compose up'));
    expect(ups.map((l) => /TAG=(\S+)/.exec(l)![1])).toEqual(['v2', 'v1']);
    expect(s.current()).toBe('v1');
  });
  it('healthy release records the new tag', () => {
    const s = sandbox({ healthyTag: 'v2', currentTag: 'v1' });
    expect(s.run('release', 'v2').status).toBe(0);
    expect(s.current()).toBe('v2');
  });
  it('migrate connects with full TLS verification against the baked-in RDS CA', () => {
    const s = sandbox({ healthyTag: 'v1', currentTag: 'v1' });
    expect(s.run('migrate', 'v2').status).toBe(0);
    expect(s.log()).toContain('ENVFILE DATABASE_URL=postgres://bms_migrator:encoded@stub-value:5432/bms?sslmode=verify-full&sslrootcert=/etc/bms/rds-ca.pem');
  });
  it('migrate failure does not touch containers or current-tag', () => {
    const s = sandbox({ healthyTag: 'v1', currentTag: 'v1', migrateFails: true });
    const r = s.run('migrate', 'v2');
    expect(r.status).not.toBe(0);
    expect(s.log()).not.toMatch(/compose (up|pull|down|stop)/);
    expect(s.current()).toBe('v1');
  });
  it('same-tag redeploy: healthy applies changed settings at the same tag (deleting a live-messaging switch must take effect)', () => {
    const ok = sandbox({ healthyTag: 'v1', currentTag: 'v1' });
    const r = ok.run('release', 'v1');
    expect(r.status, r.stderr).toBe(0);
    // Compose recreates only the containers whose rendered settings changed; no new image and no forced restart.
    expect(ok.log().split('\n').filter((l) => l.includes('compose up'))).toEqual(['docker TAG=v1 compose up -d --remove-orphans']);
    expect(ok.log()).not.toMatch(/compose pull| rmi /);
    expect(ok.current()).toBe('v1');
  });
  it('same-tag redeploy: settings that break the release fail the job and say what to do', () => {
    const s = sandbox({ healthyTag: 'v1', currentTag: 'v1', unhealthyAfterUp: true });
    const r = s.run('release', 'v1');
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/settings.*Parameter Store/);
  });
  it('same-tag redeploy of an unhealthy release is refused without touching containers', () => {
    const bad = sandbox({ healthyTag: 'other', currentTag: 'v1' });
    const r = bad.run('release', 'v1');
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('Refusing a same-tag redeploy');
    expect(bad.log()).not.toMatch(/compose up/);
    expect(bad.current()).toBe('v1');
  });
  it('tls-reload re-renders and recreates only caddy at the running tag; current-tag unchanged', () => {
    const s = sandbox({ healthyTag: 'v1', currentTag: 'v1' });
    const r = s.run('tls-reload', 'ignored');
    expect(r.status).toBe(0);
    const ups = s.log().split('\n').filter((l) => l.includes('compose up'));
    expect(ups).toEqual(['docker TAG=v1 compose up -d --no-deps --force-recreate caddy']);
    expect(s.log()).not.toMatch(/compose pull|docker login/);
    expect(s.current()).toBe('v1');
  });
  it('tls-reload refuses when nothing is released yet', () => {
    const s = sandbox({ healthyTag: 'v1' });
    expect(s.run('tls-reload', 'ignored').status).toBe(1);
    expect(s.log()).not.toMatch(/compose up/);
  });
  it('rejects a malformed tag', () => {
    const s = sandbox({ healthyTag: 'v1' });
    expect(s.run('release', 'v2; rm -rf /').status).toBe(2);
  });
});
