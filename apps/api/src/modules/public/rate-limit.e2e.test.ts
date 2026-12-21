import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { startHarness } from '../../../test/harness';
import { TEST_PUBLIC_RATE_KEY } from '../../config';
import { families as manyFamilies, family, newToken, sha256, type H } from './public-fixtures';
import { counterKey } from './rate-limit.service';

describe('public rate limits', () => {
  let h: H;
  let gz: string;
  const open = (token: string, ip?: string) => {
    const r = h.withOrigin(h.http().post('/api/public/digital-id'));
    return (ip ? r.set('x-bms-client-ip', ip) : r).send({ token });
  };
  afterEach(() => vi.restoreAllMocks());

  beforeAll(async () => {
    h = await startHarness();
    gz = h.country('GZ');
  });
  afterAll(() => h?.stop());

  it('a token may be opened 60 times a minute; the 61st is refused with the wait, and others are not affected', async () => {
    const f = await family(h, gz);
    const other = await family(h, gz);
    const spy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    for (let i = 0; i < 60; i += 20) await Promise.all(Array.from({ length: 20 }, () => open(f.token, '192.0.2.10').expect(200)));
    const res = await open(f.token, '192.0.2.11').expect(429); // another address: the limit follows the token
    expect(res.body).toMatchObject({ code: 'too_many_requests', message: { en: expect.stringContaining('Too many'), ar: expect.any(String) } });
    expect(Number(res.headers['retry-after'])).toBeGreaterThanOrEqual(1);
    expect(spy.mock.calls.map((c) => String(c[0]))).toContain(JSON.stringify({ metric: 'PublicRefusals', reason: 'token_rate' }));
    await open(other.token, '192.0.2.10').expect(200);
    // the window restarts: a minute later the card opens again
    await h.admin(`update rate_counters set window_start = now() - interval '2 minutes' where window_start > now() - interval '1 minute'`);
    await open(f.token, '192.0.2.12').expect(200);
  }, 60_000);

  it('an address may make 600 requests a minute; the 601st is refused', async () => {
    const families = await manyFamilies(h, gz, 30);
    const ip = '192.0.2.20';
    const statuses: number[] = [];
    // 30 cards x 20 views = 600 (each token stays under its own 60)
    const all = families.flatMap((f) => Array.from({ length: 20 }, () => f));
    for (let i = 0; i < all.length; i += 30) statuses.push(...(await Promise.all(all.slice(i, i + 30).map(async (f) => (await open(f.token, ip)).status))));
    expect(statuses.filter((s) => s === 200)).toHaveLength(600);
    const spy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const res = await open(families[0]!.token, ip).expect(429);
    expect(res.body.code).toBe('too_many_requests');
    expect(spy.mock.calls.map((c) => String(c[0]))).toContain(JSON.stringify({ metric: 'PublicRefusals', reason: 'ip_rate' }));
    // a different address is counted on its own
    await open(families[0]!.token, '192.0.2.21').expect(200);
  }, 120_000);

  it('counts the address from x-bms-client-ip, and from the socket when none is given', async () => {
    const f = await family(h, gz);
    for (let i = 0; i < 30; i++) await open(newToken(), '192.0.2.30').expect(404);
    await open(newToken(), '192.0.2.30').expect(429);
    await open(newToken(), '192.0.2.31').expect(404);
    // no header: the socket peer (loopback in this test) is the key; its own counter, apart from the two above
    await open(f.token).expect(200);
    const keys = await h.admin<{ key: string }>(`select key from rate_counters`);
    expect(keys.length).toBeGreaterThan(3);
    for (const k of keys) expect(k.key).toMatch(/^[0-9a-f]{64}$/);
  });

  it('stores only keyed HMACs: no raw address or token, and not a plain hash of one, is in rate_counters', async () => {
    const f = await family(h, gz);
    await open(f.token, '192.0.2.40').expect(200);
    await open('tp1.unknown-planted-token', '192.0.2.41').expect(404);
    const rows = await h.admin<{ t: string }>(`select c::text as t from rate_counters c`);
    const all = rows.map((r) => r.t).join('\n');
    for (const secret of ['192.0.2.40', '192.0.2.41', f.token, 'unknown-planted-token', sha256(f.token)]) expect(all).not.toContain(secret);
    // the per-token key is the hash of "token:<token hash>"
    expect(all).toContain(counterKey(TEST_PUBLIC_RATE_KEY, 'token', sha256(f.token)));
    expect(all).toContain(counterKey(TEST_PUBLIC_RATE_KEY, 'ip', '192.0.2.40'));
    expect(all).toContain(counterKey(TEST_PUBLIC_RATE_KEY, 'invalid', '192.0.2.41'));
    // an unkeyed hash of the same subject (what a leaked table could be brute-forced against) matches nothing
    for (const plain of [sha256('ip:192.0.2.40'), sha256('invalid:192.0.2.41'), sha256(`token:${sha256(f.token)}`)]) expect(all).not.toContain(plain);
  });

  it('writes no audit rows for the counters', async () => {
    expect(await h.admin(`select 1 from audit_log where table_name = 'rate_counters'`)).toEqual([]);
  });
});
