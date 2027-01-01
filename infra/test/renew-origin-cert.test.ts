import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const script = join(__dirname, '..', 'scripts', 'renew-origin-cert.sh');
const has = (cmd: string, args: string[]) => spawnSync(cmd, args).status === 0;
const ready = has('bash', ['-c', 'true']) && has('openssl', ['version']) && has('bash', ['-c', 'date -d "Jan 1 2030" +%s']);
const posix = (p: string) => p.replace(/\\/g, '/').replace(/^([A-Za-z]):/, '/$1');
const DOMAIN = 'origin.example.org';

/** Self-signed certificate + key for `cn`, valid `days`. Returns [certPem, keyPem]. */
function selfSigned(dir: string, name: string, cn: string, days: number): [string, string] {
  const crt = join(dir, `${name}.crt`);
  const key = join(dir, `${name}.key`);
  const r = spawnSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes',
    '-keyout', key, '-out', crt, '-days', String(days), '-subj', `/CN=${cn}`, '-addext', `subjectAltName=DNS:${cn}`], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(r.stderr);
  return [readFileSync(crt, 'utf8'), readFileSync(key, 'utf8')];
}

function sandbox(opts: { protocol?: string; oldDays: number; apiCodes?: string[]; noCert?: 'missing' | 'denied' }) {
  const dir = mkdtempSync(join(tmpdir(), 'bms-renew-'));
  const bin = join(dir, 'bin');
  const params = join(dir, 'params');
  const scripts = join(dir, 'scripts');
  mkdirSync(bin);
  mkdirSync(params);
  mkdirSync(scripts);
  const log = join(dir, 'calls.log');
  writeFileSync(log, '');
  const [oldCert, oldKey] = selfSigned(dir, 'old', DOMAIN, opts.oldDays);
  const set = (n: string, v: string) => writeFileSync(join(params, n.replace(/\//g, '_')), v);
  set('/bms/origin-protocol', opts.protocol ?? 'https');
  set('/bms/origin-domain', DOMAIN);
  set('/bms/app-base-url', 'https://app.example.org');
  set('/bms/origin-tls/cert', oldCert);
  set('/bms/origin-tls/key', oldKey);
  if (opts.noCert) rmSync(join(params, '_bms_origin-tls_cert'));
  // New chain from "lego": a leaf for the domain plus two large filler certificates, so trimming has work to do.
  const [leaf, leafKey] = selfSigned(dir, 'leaf', DOMAIN, 90);
  const [fill1] = selfSigned(dir, 'f1', 'filler-one-' + 'x'.repeat(40), 90);
  const [fill2] = selfSigned(dir, 'f2', 'filler-two-' + 'y'.repeat(40), 90);
  const big = (pem: string) => pem.repeat(1); // each ~700 bytes
  writeFileSync(join(dir, 'new-chain.crt'), leaf + big(fill1) + big(fill2) + fill1 + fill2 + fill1);
  writeFileSync(join(dir, 'new.key'), leafKey);
  const stub = (name: string, body: string) => {
    writeFileSync(join(bin, name), `#!/usr/bin/env bash\n${body}\n`);
    chmodSync(join(bin, name), 0o755);
  };
  stub('sleep', 'exit 0');
  stub('aws', `
echo "aws $*" >> "$CALLS"
name=""; value=""; prev=""
for a in "$@"; do [ "$prev" = --name ] && name="$a"; [ "$prev" = --value ] && value="$a"; prev="$a"; done
f="$PARAMS/$(echo "$name" | tr / _)"
case "$1 $2" in
  "ssm get-parameter") [ -f "$f" ] || { echo "An error occurred ($NO_CERT)" >&2; exit 254; }; cat "$f" ;;
  "ssm put-parameter") case "$value" in file://*) value="$(cat "\${value#file://}")" ;; esac; printf '%s' "$value" > "$f" ;;
  "sts get-caller-identity") echo 123456789012 ;;
esac`);
  stub('lego', `
echo "lego $*" >> "$CALLS"
path=""; prev=""; for a in "$@"; do [ "$prev" = --path ] && path="$a"; prev="$a"; done
mkdir -p "$path/certificates"
cp "$FIXTURES/new-chain.crt" "$path/certificates/${DOMAIN}.crt"
cp "$FIXTURES/new.key" "$path/certificates/${DOMAIN}.key"`);
  // curl answers the queued codes in order, then 401.
  writeFileSync(join(dir, 'codes'), (opts.apiCodes ?? []).join('\n') + (opts.apiCodes?.length ? '\n' : ''));
  stub('curl', `
echo "curl $*" >> "$CALLS"
c="$(head -n1 "$FIXTURES/codes")"; sed -i '1d' "$FIXTURES/codes" 2>/dev/null || true
printf '%s' "\${c:-401}"`);
  // The script calls ssm-run.sh next to itself: copy the script into a sandbox with a stubbed ssm-run.sh.
  writeFileSync(join(scripts, 'renew-origin-cert.sh'), readFileSync(script, 'utf8'));
  chmodSync(join(scripts, 'renew-origin-cert.sh'), 0o755);
  writeFileSync(join(scripts, 'ssm-run.sh'), '#!/usr/bin/env bash\necho "ssm-run $* REGISTRY=$REGISTRY TAG=$TAG" >> "$CALLS"\n');
  chmodSync(join(scripts, 'ssm-run.sh'), 0o755);
  const run = (env: Record<string, string> = {}) =>
    spawnSync('bash', [posix(join(scripts, 'renew-origin-cert.sh'))], {
      encoding: 'utf8',
      env: {
        ...process.env, AWS_REGION: 'us-east-1',
        PATH: `${posix(bin)}:${process.env.PATH}`,
        CALLS: posix(log),
        PARAMS: posix(params),
        FIXTURES: posix(dir),
        DOMAIN,
        NO_CERT: opts.noCert === 'denied' ? 'AccessDeniedException' : 'ParameterNotFound',
        ENV_NAME: 'staging',
        INSTANCE_ID: 'i-0123456789abcdef0',
        CF_DNS_API_TOKEN: 'token',
        ...env,
      },
    });
  // Windows openssl writes CRLF; the script's text tools write LF. Compare PEM content, not line endings.
  const lf = (x: string) => x.replace(/\r/g, '');
  const param = (n: string) => lf(readFileSync(join(params, n.replace(/\//g, '_')), 'utf8'));
  return { run, log: () => readFileSync(log, 'utf8'), param, oldCert: lf(oldCert), oldKey: lf(oldKey), leaf: lf(leaf), leafKey: lf(leafKey) };
}

describe.skipIf(!ready)('renew-origin-cert.sh', () => {
  it('does nothing while more than 30 days are left', () => {
    const s = sandbox({ oldDays: 60 });
    const r = s.run();
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toMatch(/days left .*nothing to do/);
    expect(s.log()).not.toMatch(/^lego|put-parameter|ssm-run/m);
  });
  it('does nothing in the HTTP origin mode', () => {
    const s = sandbox({ protocol: 'http', oldDays: 1 });
    expect(s.run().status).toBe(0);
    expect(s.log()).not.toMatch(/^lego/m);
  });
  it('when due: renews, trims the chain under 4 KB keeping the leaf first, stores both, reloads Caddy, checks the API', () => {
    const s = sandbox({ oldDays: 10 });
    const r = s.run();
    expect(r.status, r.stderr + r.stdout).toBe(0);
    expect(s.log()).toMatch(/^lego run --accept-tos --account-id bms-staging --dns cloudflare .*--domains origin\.example\.org/m);
    const cert = s.param('/bms/origin-tls/cert');
    expect(cert.length).toBeLessThanOrEqual(4096);
    expect(cert.startsWith(s.leaf.trim())).toBe(true);
    expect(s.param('/bms/origin-tls/key').trim()).toBe(s.leafKey.trim());
    expect(s.log()).toMatch(/ssm-run i-0123456789abcdef0 tls-reload REGISTRY=123456789012\.dkr\.ecr\.us-east-1\.amazonaws\.com\/bms\/staging/);
    expect(s.log()).toContain('https://app.example.org/api/me');
    expect(s.log()).not.toContain('PRIVATE KEY'); // never on a command line
  });
  it('a new environment: issues and stores the first certificate, and reloads nothing', () => {
    const s = sandbox({ oldDays: 1, noCert: 'missing' });
    const r = s.run({ ENV_NAME: 'prod' });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain('first certificate');
    expect(s.param('/bms/origin-tls/cert').startsWith(s.leaf.trim())).toBe(true);
    expect(s.param('/bms/origin-tls/key').trim()).toBe(s.leafKey.trim());
    expect(s.log()).not.toMatch(/ssm-run|curl/);
  });
  it('a certificate it may not read is not replaced', () => {
    const s = sandbox({ oldDays: 1, noCert: 'denied' });
    const r = s.run();
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('cannot read the current certificate');
    expect(s.log()).not.toMatch(/^lego|put-parameter/m);
  });
  it('FORCE renews even when not due', () => {
    const s = sandbox({ oldDays: 80 });
    expect(s.run({ FORCE: 'true' }).status).toBe(0);
    expect(s.log()).toMatch(/^lego run/m);
  });
  it('restores the previous certificate and fails when CloudFront cannot reach the API afterwards', () => {
    const s = sandbox({ oldDays: 10, apiCodes: Array(18).fill('502') });
    const r = s.run();
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('restoring the previous one');
    expect(s.param('/bms/origin-tls/cert').trim()).toBe(s.oldCert.trim());
    expect(s.param('/bms/origin-tls/key').trim()).toBe(s.oldKey.trim());
    expect(s.log().match(/ssm-run .* tls-reload/g)).toHaveLength(2);
  });
});
