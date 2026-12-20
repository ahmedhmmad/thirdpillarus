import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { startTestDb, type TestDb } from '@bms/test-db';
import { runRatesFeed } from './rates-feed';

const KEY = 'sekret-app-id-123';
const TS = Date.UTC(2031, 4, 7, 6, 30) / 1000; // 2031-05-07 UTC
const body = (over: Record<string, number> = {}) => ({ timestamp: TS, base: 'USD', rates: { EGP: 50, ILS: 3.6, JOD: 0.709, XAU: 0.0005, XAG: 0.04, ...over } });
const ok = (b: unknown) => async () => new Response(JSON.stringify(b), { status: 200 });

describe('daily rates feed', () => {
  let tdb: TestDb;
  const admin = async (text: string, params: unknown[] = []) => {
    const c = new pg.Client({ connectionString: tdb.url });
    await c.connect();
    try { return (await c.query(text, params)).rows; } finally { await c.end(); }
  };
  const rows = () => admin(`select currency, usd_per_unit::text as usd, source, status, country_id from rates where rate_date = '2031-05-07' order by currency`);
  const run = (fetchFn: typeof fetch, appId: string | null = KEY, logs: Record<string, unknown>[] = []) =>
    runRatesFeed({ db: tdb.asRole('app_worker'), appId: appId ?? undefined, fetch: fetchFn, log: (l) => void logs.push(l) });

  beforeAll(async () => {
    tdb = await startTestDb();
    await tdb.migrate();
  });
  afterAll(() => tdb?.stop());

  it('proposes FX and metals as global feed rows (EGP 0.02, XAU to 10 dp); a second run adds nothing; the key is never logged', async () => {
    const logs: Record<string, unknown>[] = [];
    const urls: string[] = [];
    const f = (async (u: string | URL | Request) => { urls.push(String(u)); return ok(body())(); }) as typeof fetch;
    expect(await run(f, KEY, logs)).toEqual({ proposed: 5 });
    const r = await rows();
    expect(r.map((x) => x.currency)).toEqual(['EGP', 'ILS', 'JOD', 'XAG', 'XAU']);
    const by = Object.fromEntries(r.map((x) => [x.currency, x]));
    expect(by.EGP.usd).toBe('0.0200000000');
    expect(by.XAU.usd).toBe('64.3014931373');
    for (const x of r) expect([x.source, x.status, x.country_id]).toEqual(['feed', 'proposed', null]);
    expect(urls).toHaveLength(1);
    expect(await run(f)).toEqual({ proposed: 0 });
    expect(await rows()).toHaveLength(5);
    expect(JSON.stringify(logs)).not.toContain(KEY);
  });

  it('skips a currency that already has a row for the day', async () => {
    const ts = Date.UTC(2031, 4, 8, 7) / 1000;
    await admin(`insert into rates (rate_date, currency, usd_per_unit, source, status) values ('2031-05-08', 'EGP', 0.03, 'manual', 'confirmed')`);
    expect(await run(ok({ ...body(), timestamp: ts }))).toEqual({ proposed: 4 });
    const r = await admin(`select usd_per_unit::text as usd, source from rates where rate_date = '2031-05-08' and currency = 'EGP'`);
    expect(r).toEqual([{ usd: '0.0300000000', source: 'manual' }]);
  });

  it('with no key it logs rates_feed.off and does not fetch', async () => {
    const logs: Record<string, unknown>[] = [];
    let called = 0;
    expect(await run((async () => { called++; return ok(body())(); }) as typeof fetch, null, logs)).toEqual({ proposed: 0 });
    expect(called).toBe(0);
    expect(logs).toEqual([{ event: 'rates_feed.off' }]);
  });

  it('a failed fetch logs rates_feed.failed with the status only, and a thrown error carries no key', async () => {
    const logs: Record<string, unknown>[] = [];
    expect(await run((async () => new Response('bad ' + KEY, { status: 401 })) as typeof fetch, KEY, logs)).toEqual({ proposed: 0 });
    expect(await run((async () => { throw new Error(`connect failed https://x?app_id=${KEY}`); }) as typeof fetch, KEY, logs)).toEqual({ proposed: 0 });
    expect(logs.map((l) => l.event)).toEqual(['rates_feed.failed', 'rates_feed.failed']);
    expect(logs[0]).toMatchObject({ status: 401 });
    expect(JSON.stringify(logs)).not.toContain(KEY);
  });

  it('a missing symbol is skipped and logged; the rest are proposed', async () => {
    const logs: Record<string, unknown>[] = [];
    const b = body();
    delete (b.rates as Record<string, number>).XAG;
    const ts = Date.UTC(2031, 4, 9, 7) / 1000;
    expect(await run(ok({ ...b, timestamp: ts }), KEY, logs)).toEqual({ proposed: 4 });
    expect(logs).toContainEqual({ event: 'rates_feed.symbol_missing', symbol: 'XAG' });
  });

  it('the worker cannot write rates directly', async () => {
    await expect(tdb.asRole('app_worker').insertInto('rates' as never).values({ rate_date: '2031-06-01', currency: 'EGP', usd_per_unit: 1, source: 'feed' } as never).execute()).rejects.toThrow();
  });
});
