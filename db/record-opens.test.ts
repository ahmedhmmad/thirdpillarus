import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { sql } from 'kysely';
import { startTestDb, type TestDb } from '@bms/test-db';

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

/** 0115: which family pages a person opened, once per clock hour. */
describe('record_opens (0115)', () => {
  let db: TestDb;
  let gz: string, eg: string, family: string, other: string;
  const U = '00000000-0000-0000-0000-0000000000c1';

  async function as(user: string | null, countries: string[], text: string, params: unknown[] = []): Promise<Row[]> {
    const c = new pg.Client({ connectionString: db.url });
    await c.connect();
    try {
      if (user) await c.query(`select set_config('app.user_id', $1, false), set_config('app.country_ids', $2, false)`, [user, countries.join(',')]);
      return (await c.query(text, params)).rows;
    } finally {
      await c.end();
    }
  }
  const a = (text: string, params: unknown[] = []) => as(null, [], text, params);
  const open = (id: string, countries = [gz]) => as(U, countries, `select app.record_open($1)`, [id]);

  beforeAll(async () => {
    db = await startTestDb();
    await db.migrate();
    gz = (await a(`select id from countries where code = 'GZ'`))[0]!.id;
    eg = (await a(`select id from countries where code = 'EG'`))[0]!.id;
    await a(`insert into users (id, email, name_en) values ($1, 'opens@example.org', 'O')`, [U]);
    const add = async (c: string) => (await a(
      `insert into households (country_id, status, intake_source, preferred_language) values ($1, 'active', 'staff', 'ar') returning id`, [c]))[0]!.id as string;
    family = await add(gz);
    other = await add(eg);
  });
  afterAll(() => db?.stop());

  it('two openings in one hour are one row, the next hour a second', async () => {
    await open(family);
    await open(family);
    const rows = await a(`select user_id, household_id, country_id, hour = date_trunc('hour', opened_at) as on_hour from record_opens`);
    expect(rows).toEqual([{ user_id: U, household_id: family, country_id: gz, on_hour: true }]);
    await a(`update record_opens set hour = hour - interval '1 hour', opened_at = opened_at - interval '1 hour'`);
    await open(family);
    expect(await a(`select 1 from record_opens`)).toHaveLength(2);
  });

  it('a missing family, or one outside the session countries, records nothing', async () => {
    const before = (await a(`select 1 from record_opens`)).length;
    await open('00000000-0000-4000-8000-0000000000ff');
    await open(other);
    expect(await a(`select 1 from record_opens`)).toHaveLength(before);
  });

  it('app_api and app_worker cannot read, change or delete rows; the table is not audited', async () => {
    for (const role of ['app_api', 'app_worker'] as const) {
      const d = db.asRole(role, [gz]);
      await expect(sql`select 1 from record_opens`.execute(d)).rejects.toThrow(/permission denied/);
      await expect(sql`insert into record_opens (user_id, household_id, country_id, hour) values (${U}, ${family}, ${gz}, now())`.execute(d)).rejects.toThrow(/permission denied/);
      await expect(sql`update record_opens set opened_at = now()`.execute(d)).rejects.toThrow(/permission denied/);
      await expect(sql`delete from record_opens`.execute(d)).rejects.toThrow(/permission denied/);
    }
    expect(await a(`select relrowsecurity, relforcerowsecurity from pg_class where oid = 'public.record_opens'::regclass`)).toEqual([{ relrowsecurity: true, relforcerowsecurity: true }]);
    expect(await a(`select 1 from audit_log where table_name = 'record_opens'`)).toEqual([]);
  });

  it('a deleted draft takes its openings with it', async () => {
    const id = (await a(`insert into households (country_id, status, intake_source, preferred_language) values ($1, 'draft', 'staff', 'ar') returning id`, [gz]))[0]!.id as string;
    await open(id);
    await a(`delete from households where id = $1`, [id]);
    expect(await a(`select 1 from record_opens where household_id = $1`, [id])).toEqual([]);
  });
});
