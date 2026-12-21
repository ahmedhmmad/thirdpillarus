import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { sql } from 'kysely';
import { startTestDb, type TestDb } from '@bms/test-db';

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

async function admin<T extends pg.QueryResultRow>(url: string, text: string, params: unknown[] = []): Promise<T[]> {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try {
    return (await c.query<T>(text, params)).rows;
  } finally {
    await c.end();
  }
}

/** 0086: app.home_match_record records any country's pair only for the nightly worker; other sessions only their own countries. */
describe('home_match_record country scope', () => {
  let db: TestDb;
  let gz: string, eg: string;
  const hh = async (country: string) => (await admin<Row>(db.url,
    `insert into households (country_id, status, intake_source, preferred_language, address) values ($1,'active','staff','ar','{"governorate":"Gaza","details":"Street 1"}') returning id`, [country]))[0]!.id as string;
  beforeAll(async () => {
    db = await startTestDb();
    await db.migrate();
    gz = (await admin<Row>(db.url, `select id from countries where code = 'GZ'`))[0]!.id;
    eg = (await admin<Row>(db.url, `select id from countries where code = 'EG'`))[0]!.id;
  });
  afterAll(async () => {
    await db.stop();
  });
  const record = async (role: 'app_api' | 'app_worker', countries: string[], a: string, b: string) => {
    const k = db.asRole(role, countries, '');
    try {
      return (await sql<Row>`select app.home_match_record(${a}::uuid, ${b}::uuid, 'high', '[]'::jsonb) as r`.execute(k)).rows[0]!.r;
    } finally {
      await k.destroy();
    }
  };

  it('an API session with no countries records nothing', async () => {
    await expect(record('app_api', [], await hh(gz), await hh(gz))).rejects.toThrow(/country not in session scope/);
  });

  it('an API session records only pairs of its own countries', async () => {
    await expect(record('app_api', [eg], await hh(gz), await hh(gz))).rejects.toThrow(/country not in session scope/);
    expect(await record('app_api', [gz], await hh(gz), await hh(gz))).toBe('inserted');
  });

  it('the nightly worker records any country', async () => {
    expect(await record('app_worker', [], await hh(gz), await hh(gz))).toBe('inserted');
  });
});
