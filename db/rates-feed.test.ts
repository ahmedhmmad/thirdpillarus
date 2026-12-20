import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { sql } from 'kysely';
import { startTestDb, type TestDb } from '@bms/test-db';

/** 0073: app.propose_feed_rate, the only way the worker adds a rate (a global feed/proposed row, never over an existing one). */
describe('rates feed (0073)', () => {
  let db: TestDb;
  const admin = async (text: string, params: unknown[] = []) => {
    const c = new pg.Client({ connectionString: db.url });
    await c.connect();
    try { return (await c.query(text, params)).rows; } finally { await c.end(); }
  };
  const propose = async (date: string, cur: string, usd: number | string, role: 'app_worker' | 'app_api' = 'app_worker') =>
    (await sql<{ r: boolean }>`select app.propose_feed_rate(${date}::date, ${cur}::char(3), ${usd}::numeric) as r`.execute(db.asRole(role))).rows[0]!.r;

  beforeAll(async () => {
    db = await startTestDb();
    await db.migrate();
  });
  afterAll(() => db?.stop());

  it('adds a global feed/proposed row once, and not when any source already has the date and currency', async () => {
    expect(await propose('2032-01-05', 'EGP', '0.02')).toBe(true);
    expect(await propose('2032-01-05', 'EGP', '0.03')).toBe(false);
    await admin(`insert into rates (rate_date, currency, usd_per_unit, source, status) values ('2032-01-05', 'ILS', 0.27, 'manual', 'proposed')`);
    expect(await propose('2032-01-05', 'ILS', '0.28')).toBe(false);
    const r = await admin(`select currency, usd_per_unit::text as usd, source, status, country_id from rates where rate_date = '2032-01-05' order by currency`);
    expect(r).toEqual([
      { currency: 'EGP', usd: '0.0200000000', source: 'feed', status: 'proposed', country_id: null },
      { currency: 'ILS', usd: '0.2700000000', source: 'manual', status: 'proposed', country_id: null },
    ]);
  });

  it('refuses other currencies and non-positive values, and the API role cannot call it', async () => {
    await expect(propose('2032-01-06', 'USD', '1')).rejects.toThrow(/does not propose/);
    await expect(propose('2032-01-06', 'EGP', '0')).rejects.toThrow(/greater than zero/);
    await expect(propose('2032-01-06', 'EGP', '0.02', 'app_api')).rejects.toThrow(/permission denied/i);
  });

  it('a fed row stays immutable apart from confirmation (guard intact)', async () => {
    await propose('2032-01-07', 'XAU', '64.3014931373');
    await expect(admin(`update rates set usd_per_unit = 1 where rate_date = '2032-01-07'`)).rejects.toThrow(/immutable/);
  });
});
