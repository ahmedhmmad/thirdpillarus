import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { sql } from 'kysely';
import { startTestDb, type TestDb } from '@bms/test-db';
import { runHomeMatchNightly } from './home-match-nightly';

describe('home match nightly', () => {
  let tdb: TestDb;
  let gz: string;
  let eg: string;
  const admin = async (text: string, params: unknown[] = []) => {
    const c = new pg.Client({ connectionString: tdb.url });
    await c.connect();
    try { return (await c.query(text, params)).rows; } finally { await c.end(); }
  };
  const household = async (country: string, details: string, area = 'Rimal', status = 'active') =>
    (await admin(
      `insert into households (country_id, status, intake_source, preferred_language, address) values ($1,$2,'staff','ar',$3::jsonb) returning id`,
      [country, status, JSON.stringify({ governorate: 'Gaza', area, details })]))[0].id as string;
  const reviews = () => admin(`select household_a, household_b, strength, status, reasons from home_match_reviews order by created_at`);
  const run = () => runHomeMatchNightly(tdb.asRole('app_worker'), () => undefined);

  beforeAll(async () => {
    tdb = await startTestDb();
    await tdb.migrate();
    gz = (await admin(`select id from countries where code = 'GZ'`))[0].id;
    eg = (await admin(`select id from countries where code = 'EG'`))[0].id;
  });
  afterAll(() => tdb?.stop());

  it('nightly creates one review per pair, ordered, and a second run adds nothing', async () => {
    const a = await household(gz, 'Al-Amal building, Floor 3, flat 7');
    const b = await household(gz, 'Al Amal bldg, 3rd floor, apt 7');
    await household(gz, 'Al-Amal building, Floor 4, flat 7'); // another floor
    await household(gz, 'Al-Amal building, Floor 3, flat 7', 'Rafah'); // another area
    await household(gz, 'Al-Amal building, Floor 3, flat 7', 'Rimal', 'denied'); // no longer a family we serve
    await household(eg, 'Al-Amal building, Floor 3, flat 7'); // another country: never paired across countries
    const logs: Record<string, unknown>[] = [];
    expect(await runHomeMatchNightly(tdb.asRole('app_worker'), (l) => void logs.push(l))).toEqual({ pairs: 1, inserted: 1, reopened: 0 });
    expect(logs[0]).toMatchObject({ event: 'homes.match_nightly', pairs: 1 });
    const [lo, hi] = a < b ? [a, b] : [b, a];
    expect(await reviews()).toEqual([{ household_a: lo, household_b: hi, strength: 'high', status: 'open', reasons: ['same_area', 'same_name', 'same_units'] }]);
    expect(await run()).toEqual({ pairs: 1, inserted: 0, reopened: 0 });
    expect((await reviews()).length).toBe(1);
  });

  it('dismissed pair not re-suggested; an address edit reopens it', async () => {
    await admin(`update home_match_reviews set status = 'dismissed', decided_at = now()`);
    await run();
    expect((await reviews())[0].status).toBe('dismissed');
    const [r] = await admin(`select household_a from home_match_reviews`);
    await admin(`update households set address = jsonb_set(address, '{details}', '"Al-Amal bldg, floor 3, apartment 7"') where id = $1`, [r.household_a]);
    expect(await run()).toMatchObject({ reopened: 1 });
    expect((await reviews())[0].status).toBe('open');
  });

  it('linked households are never suggested', async () => {
    const a = await household(gz, 'Nour tower flat 12', 'Tal al-Hawa');
    const b = await household(gz, 'Nour tower flat 12', 'Tal al-Hawa');
    await admin(`insert into household_links (country_id, household_id, linked_household_id, reason) values ($1,$2,$3,'split_at_intake')`, [gz, a, b]);
    await run();
    expect((await admin(`select 1 from home_match_reviews where $1 in (household_a, household_b)`, [a])).length).toBe(0);
  });

  it('the worker reads and writes only through the functions', async () => {
    const w = tdb.asRole('app_worker');
    await expect(sql`select * from home_match_reviews`.execute(w)).rejects.toThrow(/permission denied/i);
    await expect(sql`select * from households`.execute(w)).rejects.toThrow(/permission denied/i);
    await expect(sql`select app.home_match_unlink(gen_random_uuid())`.execute(w)).rejects.toThrow(/permission denied/i);
  });
});
