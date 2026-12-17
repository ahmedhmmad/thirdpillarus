import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { Kysely, PostgresDialect } from 'kysely';
import { startTestDb, type TestDb } from '@bms/test-db';
import { ConfigCache } from './config-cache';
import { FakeSecretStore } from './secret-store.fake';

let tdb: TestDb;
let db: Kysely<Record<string, unknown>>;
const store = new FakeSecretStore();
const admin = async (text: string, params: unknown[] = []): Promise<void> => {
  const c = new pg.Client({ connectionString: tdb.url });
  await c.connect();
  try { await c.query(text, params); } finally { await c.end(); }
};
/** Activates a set the way the API does (without notify unless asked). */
async function activate(version: number, secrets: { key: string; token: string }, notify: boolean): Promise<void> {
  const [k, a] = [await store.put('/bms/twilio/api-key-secret', secrets.key), await store.put('/bms/twilio/auth-token', secrets.token)];
  await admin(`update messaging_config set config_version = $1, account_sid = 'AC1', api_key_sid = 'SK1', api_key_secret_version = $2, auth_token_version = $3, global_paused = false where id = 1`, [version, k, a]);
  if (notify) await admin(`select pg_notify('messaging_config', $1)`, [String(version)]);
}
const until = async (check: () => Promise<boolean>, ms: number): Promise<number> => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (await check()) return Date.now() - t0;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error('condition not met in time');
};

beforeAll(async () => {
  tdb = await startTestDb();
  await tdb.migrate();
  db = new Kysely({ dialect: new PostgresDialect({ pool: new pg.Pool({ connectionString: tdb.url, max: 2 }) }) });
});
afterAll(async () => { await db?.destroy(); await tdb?.stop(); });

describe('ConfigCache', () => {
  it('reloads within 1s of pg_notify and within the poll interval when notify was missed', async () => {
    const cache = new ConfigCache(db, store, tdb.url, 600);
    await cache.start();
    try {
      const first = await cache.current();
      expect(first).toMatchObject({ configVersion: 0, apiKeySecret: null, authToken: null, globalPaused: true });

      await activate(1, { key: 'key-one', token: 'token-one' }, true);
      const viaNotify = await until(async () => (await cache.current()).configVersion === 1, 1000);
      expect(viaNotify).toBeLessThan(1000);
      expect(await cache.current()).toMatchObject({ apiKeySecret: 'key-one', authToken: 'token-one', accountSid: 'AC1', globalPaused: false });

      // No notification: the poll (600 ms here) picks it up.
      await activate(2, { key: 'key-two', token: 'token-two' }, false);
      await until(async () => (await cache.current()).configVersion === 2, 3000);
      expect((await cache.current()).apiKeySecret).toBe('key-two');
    } finally {
      await cache.stop();
    }
  });

  it('reads secrets by explicit version, never latest', async () => {
    const s = new FakeSecretStore();
    await s.put('/bms/twilio/auth-token', 'old');
    const newest = await s.put('/bms/twilio/auth-token', 'orphan-from-a-half-finished-save');
    expect(newest).toBe(2);
    await admin(`update messaging_config set config_version = 50, auth_token_version = 1, api_key_secret_version = null, turnstile_secret_version = null where id = 1`);
    const cache = new ConfigCache(db, s, tdb.url, 60_000);
    expect((await cache.current()).authToken).toBe('old'); // the orphan newer version is never used
    expect(s.reads.every((r) => Number.isInteger(r.version) && r.version >= 1)).toBe(true);
    expect(s.reads).toContainEqual({ name: '/bms/twilio/auth-token', version: 1 });
    expect(s.reads).not.toContainEqual({ name: '/bms/twilio/auth-token', version: 2 });
  });

  it('keeps the set in use when a reload fails (store down) and recovers afterwards', async () => {
    const s = new FakeSecretStore();
    const k = await s.put('/bms/twilio/api-key-secret', 'k1');
    await admin(`update messaging_config set config_version = 60, api_key_secret_version = $1, auth_token_version = null where id = 1`, [k]);
    const cache = new ConfigCache(db, s, tdb.url, 60_000);
    expect((await cache.current()).configVersion).toBe(60);
    s.unavailable = new Error('ssm down');
    await admin(`update messaging_config set config_version = 61 where id = 1`);
    await expect(cache.reload()).rejects.toThrow('ssm down');
    expect((await cache.current()).configVersion).toBe(60);
    s.unavailable = null;
    await cache.reload();
    expect((await cache.current()).configVersion).toBe(61);
  });
});

