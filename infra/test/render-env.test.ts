import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const script = join(__dirname, '..', 'scripts', 'render-env.sh');
const hasBash = spawnSync('bash', ['-c', 'true']).status === 0;
const posix = (p: string) => p.replace(/\\/g, '/').replace(/^([A-Za-z]):/, '/$1');

/** Runs render-env.sh against a fake `aws` that serves the given SSM params (missing ones fail like ParameterNotFound). */
function render(params: Record<string, string>, denied = '', envName = '') {
  const dir = mkdtempSync(join(tmpdir(), 'bms-render-'));
  const out = join(dir, 'bms');
  const bin = join(dir, 'bin');
  mkdirSync(out);
  mkdirSync(bin);
  const store = join(dir, 'params');
  writeFileSync(store, Object.entries(params).map(([k, v]) => `${k}\t${v}`).join('\n') + '\n');
  writeFileSync(join(bin, 'aws'), `#!/usr/bin/env bash
name=""; while [ $# -gt 0 ]; do [ "$1" = --name ] && name="$2"; shift; done
[ "$name" = "$DENIED" ] && { echo "An error occurred (AccessDeniedException) when calling GetParameter" >&2; exit 254; }
awk -F'\t' -v n="$name" '$1 == n { print $2; found = 1 } END { exit !found }' "$PARAMS" || { echo "ParameterNotFound $name" >&2; exit 254; }
`);
  writeFileSync(join(bin, 'python3'), '#!/usr/bin/env bash\necho encoded\n');
  chmodSync(join(bin, 'aws'), 0o755);
  chmodSync(join(bin, 'python3'), 0o755);
  const r = spawnSync('bash', [posix(script)], {
    encoding: 'utf8',
    env: { ...process.env, AWS_REGION: 'us-east-1', PATH: `${posix(bin)}:${process.env.PATH}`, BMS_DIR: posix(out), PARAMS: posix(store), DENIED: denied, ENV_NAME: envName },
  });
  const read = (f: string) => (existsSync(join(out, f)) ? readFileSync(join(out, f), 'utf8') : undefined);
  return { r, read };
}

const base = {
  '/bms/db/host': 'db.internal',
  '/bms/db/api-password': 'a', '/bms/db/worker-password': 'w', '/bms/db/boss-password': 'b',
  '/bms/id-hmac-key': 'k', '/bms/id-number-key-id': 'arn:aws:kms:us-east-1:111:key/abc', '/bms/cognito/user-pool-id': 'us-east-1_x', '/bms/cognito/client-id': 'c',
  '/bms/app-base-url': 'https://d111.cloudfront.net', '/bms/email-from': 'no-reply@example.org', '/bms/audit-bucket': 'audit', '/bms/files-bucket': 'files-bkt',
};

describe.skipIf(!hasBash)('render-env.sh', () => {
  const field = { ...base, '/bms/origin-protocol': 'http' };
  it('omits an unset field timeout', () => {
    const { r, read } = render(field);
    expect(r.status).toBe(0);
    expect(read('api.env')).not.toContain('FIELD_ONLINE_TIMEOUT_MS=');
  });

  it('renders the field timeout in the API only', () => {
    const { r, read } = render({ ...field, '/bms/field-online-timeout-ms': '4200' });
    expect(r.status).toBe(0);
    expect(read('api.env')).toContain('FIELD_ONLINE_TIMEOUT_MS=4200\n');
    expect(read('worker.env')).not.toContain('FIELD_ONLINE_TIMEOUT_MS=');
  });

  it.each(['0', '-5', '2.5', '5s'])('rejects invalid field timeout %s', (value) => {
    const { r, read } = render({ ...field, '/bms/field-online-timeout-ms': value });
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('/bms/field-online-timeout-ms');
    expect(read('api.env')).toBeUndefined();
  });

  it('http mode: port 80, :80 site, no certificate needed', () => {
    const { r, read } = render({ ...base, '/bms/origin-protocol': 'http' });
    expect(r.stderr).toBe('');
    expect(r.status).toBe(0);
    expect(read('.env')).toBe('ORIGIN_PORT=80\n');
    expect(read('caddy.env')).toContain('CADDY_SITE_ADDRESS=:80\n');
    expect(read('caddy.env')).toContain('CADDY_TLS=tls_none\n');
    expect(read('tls/cert.pem')).toBeUndefined();
    expect(read('api.env')).toContain('APP_BASE_URL=https://d111.cloudfront.net\n');
    expect(read('api.env')).not.toContain('COOKIE_DOMAIN');
    expect(read('worker.env')).toContain('SES_FROM=no-reply@example.org\n');
    expect(read('worker.env')).toContain('AUDIT_BUCKET=audit\n');
    expect(read('api.env')).toContain('ID_NUMBER_KEY_ID=arn:aws:kms:us-east-1:111:key/abc\n');
    // the worker unseals invitation and digital ID tokens when it sends a message (key id only; the HMAC key stays with the API)
    expect(read('worker.env')).toContain('ID_NUMBER_KEY_ID=arn:aws:kms:us-east-1:111:key/abc\n');
    expect(read('worker.env')).not.toContain('ID_HMAC_KEY');
    expect(read('api.env')).toContain('FILES_BUCKET=files-bkt\n');
    expect(read('worker.env')).toContain('FILES_BUCKET=files-bkt\n'); // the worker stores PDF exports there
    // Full TLS verification against the baked-in RDS CA, for every Postgres URL.
    const tls = '@db.internal:5432/bms?sslmode=verify-full&sslrootcert=/etc/bms/rds-ca.pem\n';
    expect(read('api.env')).toContain(`DATABASE_URL=postgres://bms_api:encoded${tls}`);
    expect(read('worker.env')).toContain(`DATABASE_URL=postgres://bms_worker:encoded${tls}`);
    expect(read('worker.env')).toContain(`BOSS_DATABASE_URL=postgres://bms_boss:encoded${tls}`);
    for (const f of ['api.env', 'worker.env']) expect(read(f)).not.toMatch(/sslmode=(require|no-verify|disable|prefer)/);
  });

  it('production refuses the HTTP origin mode', () => {
    const { r, read } = render({ ...base, '/bms/origin-protocol': 'http' }, '', 'prod');
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('must be https in production');
    expect(read('api.env')).toBeUndefined();
  });

  it('a new production sends nothing: no sender mode and no permission to message everyone', () => {
    const tls = { '/bms/origin-domain': 'origin.example.org', '/bms/origin-tls/cert': 'C', '/bms/origin-tls/key': 'K' };
    const { r, read } = render({ ...base, ...tls }, '', 'prod');
    expect(r.status, r.stderr).toBe(0);
    expect(read('worker.env')).not.toMatch(/TWILIO_MODE|MESSAGING_/);
    const live = render({ ...base, ...tls, '/bms/twilio-mode': 'live', '/bms/messaging-all-recipients': 'yes' }, '', 'prod');
    expect(live.read('worker.env')).toContain('MESSAGING_ALL_RECIPIENTS=yes\n');
    expect(live.read('api.env')).not.toContain('MESSAGING_ALL_RECIPIENTS');
  });

  it('messaging everyone is refused outside production, and only the word yes is understood', () => {
    for (const env of ['staging', '']) {
      const { r, read } = render({ ...field, '/bms/messaging-all-recipients': 'yes' }, '', env);
      expect(r.status).toBe(2);
      expect(r.stderr).toContain('for production only');
      expect(read('worker.env')).toBeUndefined();
    }
    expect(render({ ...field, '/bms/messaging-all-recipients': 'true' }, '', 'staging').r.status).toBe(2);
  });

  it('MESSAGING_KEY_ALIAS goes to the API and the worker, and only when the parameter exists', () => {
    const withAlias = render({ ...base, '/bms/origin-protocol': 'http', '/bms/messaging-key-alias': 'alias/bms-staging-messaging' });
    expect(withAlias.r.status).toBe(0);
    expect(withAlias.read('api.env')).toContain('MESSAGING_KEY_ALIAS=alias/bms-staging-messaging\n');
    expect(withAlias.read('worker.env')).toContain('MESSAGING_KEY_ALIAS=alias/bms-staging-messaging\n');
    const without = render({ ...base, '/bms/origin-protocol': 'http' });
    expect(without.r.status).toBe(0);
    expect(without.read('api.env')).not.toContain('MESSAGING_KEY_ALIAS');
    expect(without.read('worker.env')).not.toContain('MESSAGING_KEY_ALIAS');
  });

  it('OXR_APP_ID goes to the worker and the API (never to other files), only when the parameter exists, and must be plain letters and digits', () => {
    const withId = render({ ...base, '/bms/origin-protocol': 'http', '/bms/oxr-app-id': 'abc123DEF' });
    expect(withId.r.status).toBe(0);
    expect(withId.read('worker.env')).toContain('OXR_APP_ID=abc123DEF\n');
    expect(withId.read('api.env')).toContain('OXR_APP_ID=abc123DEF\n');
    expect(withId.read('caddy.env')).not.toContain('OXR_APP_ID');
    expect(render({ ...base, '/bms/origin-protocol': 'http' }).read('api.env')).not.toContain('OXR_APP_ID');
    expect(render({ ...base, '/bms/origin-protocol': 'http' }).read('worker.env')).not.toContain('OXR_APP_ID');
    const bad = render({ ...base, '/bms/origin-protocol': 'http', '/bms/oxr-app-id': 'a b' });
    expect(bad.r.status).not.toBe(0);
    expect(bad.r.stderr).not.toContain('a b');
  });

  it('https mode: port 443, domain site, certificate files from SSM', () => {
    const { r, read } = render({
      ...base, '/bms/origin-protocol': 'https', '/bms/origin-domain': 'origin.example.org',
      '/bms/origin-tls/cert': 'CERT', '/bms/origin-tls/key': 'KEY', '/bms/cookie-domain': 'app.example.org',
    });
    expect(r.status).toBe(0);
    expect(read('.env')).toBe('ORIGIN_PORT=443\n');
    expect(read('caddy.env')).toContain('CADDY_SITE_ADDRESS=https://origin.example.org\n');
    expect(read('caddy.env')).toContain('CADDY_TLS=tls_files\n');
    expect(read('tls/cert.pem')).toBe('CERT\n');
    expect(read('api.env')).toContain('COOKIE_DOMAIN=app.example.org\n');
  });

  it('https mode without an origin domain fails', () => {
    const { r } = render({ ...base, '/bms/origin-protocol': 'https' });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/origin-domain is required/);
  });

  it('defaults to https when the mode parameter is absent', () => {
    const { r } = render({ ...base });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/origin-domain is required/);
  });

  it('an optional parameter that errors (not ParameterNotFound) fails instead of defaulting', () => {
    const { r, read } = render({ ...base, '/bms/origin-protocol': 'http' }, '/bms/origin-protocol');
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/AccessDenied/);
    expect(read('api.env')).toBeUndefined();
  });

  it('the family email address reaches the worker only when it is set', () => {
    const http = { ...base, '/bms/origin-protocol': 'http' };
    expect(render(http).read('worker.env')).not.toContain('SES_FAMILY_FROM');
    expect(render({ ...http, '/bms/email-family-from': 'office@example.org' }).read('worker.env')).toContain('SES_FAMILY_FROM=office@example.org\n');
  });

  it('a failed required read stops the script before any env file is written', () => {
    const { r, read } = render({ ...base, '/bms/origin-protocol': 'http' }, '/bms/email-from');
    expect(r.status).not.toBe(0);
    expect(read('api.env')).toBeUndefined();
    expect(read('worker.env')).toBeUndefined();
  });

  it('rejects invalid origin and cookie domains', () => {
    expect(render({ ...base, '/bms/origin-protocol': 'https', '/bms/origin-domain': 'bad host;x' }).r.stderr).toMatch(/origin-domain is not a valid hostname/);
    expect(render({ ...base, '/bms/origin-protocol': 'http', '/bms/cookie-domain': 'a b' }).r.stderr).toMatch(/cookie-domain is not a valid hostname/);
  });

  it('rejects a non-https app base URL', () => {
    const { r } = render({ ...base, '/bms/origin-protocol': 'http', '/bms/app-base-url': 'http://x' });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/app-base-url/);
  });
});

describe.skipIf(!hasBash)('render-env.sh files bucket', () => {
  it('a missing /bms/files-bucket fails before any env file is written', () => {
    const without: Record<string, string> = { ...base };
    delete without['/bms/files-bucket'];
    const { r, read } = render({ ...without, '/bms/origin-protocol': 'http' });
    expect(r.status).not.toBe(0);
    expect(read('api.env')).toBeUndefined();
  });
});

describe.skipIf(!hasBash)('render-env.sh id-number key id', () => {
  it('a missing /bms/id-number-key-id fails before any env file is written', () => {
    const without: Record<string, string> = { ...base };
    delete without['/bms/id-number-key-id'];
    const { r, read } = render({ ...without, '/bms/origin-protocol': 'http' });
    expect(r.status).not.toBe(0);
    expect(read('api.env')).toBeUndefined();
  });
});

describe.skipIf(!hasBash)('render-env.sh public rate key', () => {
  it('passes the key to the API only, and omits it when the parameter is not there', () => {
    const { r, read } = render({ ...base, '/bms/origin-protocol': 'http', '/bms/public-rate-key': 'RATEKEY' });
    expect(r.status).toBe(0);
    expect(read('api.env')).toContain('PUBLIC_RATE_KEY=RATEKEY\n');
    expect(read('worker.env')).not.toContain('RATEKEY');
    expect(read('caddy.env')).not.toContain('RATEKEY');
    expect(render({ ...base, '/bms/origin-protocol': 'http' }).read('api.env')).not.toContain('PUBLIC_RATE_KEY');
  });
});

describe.skipIf(!hasBash)('render-env.sh field app settings', () => {
  it('passes the signing key and min version to the API only', () => {
    const { r, read } = render({ ...base, '/bms/origin-protocol': 'http', '/bms/field-signing-key': 'SEED', '/bms/field-app-min-version': '1.2.0' });
    expect(r.status).toBe(0);
    expect(read('api.env')).toContain('FIELD_SIGNING_KEY=SEED\n');
    expect(read('api.env')).toContain('FIELD_APP_MIN_VERSION=1.2.0\n');
    expect(read('worker.env')).not.toContain('FIELD_');
    expect(read('caddy.env')).not.toContain('FIELD_');
  });

  it('passes the field app client id to the API only, and omits it when the parameter is not there', () => {
    const { r, read } = render({ ...base, '/bms/origin-protocol': 'http', '/bms/cognito/field-client-id': 'fc1' });
    expect(r.status).toBe(0);
    expect(read('api.env')).toContain('COGNITO_FIELD_CLIENT_ID=fc1\n');
    expect(read('worker.env')).not.toContain('COGNITO');
    const none = render({ ...base, '/bms/origin-protocol': 'http' });
    expect(none.read('api.env')).not.toContain('COGNITO_FIELD_CLIENT_ID');
  });

  it('both are optional at render time: the API itself refuses to start in production without a key', () => {
    const { r, read } = render({ ...base, '/bms/origin-protocol': 'http' });
    expect(r.status).toBe(0);
    expect(read('api.env')).not.toContain('FIELD_SIGNING_KEY');
    expect(read('api.env')).not.toContain('FIELD_APP_MIN_VERSION');
  });

  it('a denied read of the signing key fails before any env file is written', () => {
    const { r, read } = render({ ...base, '/bms/origin-protocol': 'http', '/bms/field-signing-key': 'SEED' }, '/bms/field-signing-key');
    expect(r.status).not.toBe(0);
    expect(read('api.env')).toBeUndefined();
  });
});
