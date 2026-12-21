import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { startTestDb, type TestDb } from '@bms/test-db';
import { migrateThrough } from './staged-migrate';
import { migrate } from './migrate';

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

async function admin(url: string, text: string, params: unknown[] = []): Promise<Row[]> {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try {
    return (await c.query(text, params)).rows;
  } finally {
    await c.end();
  }
}

/** 0071: replies linked to households and the `reply` review kind (Phase 4c, Task 6). */
describe('replies (0071)', () => {
  let db: TestDb;
  let gz: string;
  let hh: string;
  let head: string;
  const a = (text: string, params: unknown[] = []) => admin(db.url, text, params);

  beforeAll(async () => {
    db = await startTestDb();
    await migrateThrough(db.url, '0070');
    gz = (await a(`select id from countries where code = 'GZ'`))[0]!.id;
    await a(`insert into inbound_messages (sid, country_id, channel, from_e164, body) values ('SMold', $1, 'sms', '+970581111111', 'hi')`, [gz]);
    hh = (await a(`insert into households (country_id, status, intake_source, preferred_language) values ($1, 'active', 'staff', 'ar') returning id`, [gz]))[0]!.id;
    head = (await a(`insert into persons (country_id, household_id, role_in_household, name_en) values ($1, $2, 'head', 'H') returning id`, [gz, hh]))[0]!.id;
    const ph = (await a(`insert into phone_numbers (e164) values ('+970582222222') returning id`))[0]!.id;
    await a(`insert into person_contacts (country_id, person_id, phone_number_id, contact_role) values ($1, $2, $3, 'own')`, [gz, head, ph]);
    await migrate(db.url);
  });
  afterAll(() => db?.stop());

  it('an existing reply survives with no household', async () => {
    expect(await a(`select sid, household_id, person_id from inbound_messages where sid = 'SMold'`)).toEqual([{ sid: 'SMold', household_id: null, person_id: null }]);
  });

  it('a reply from a known number is linked and opens one reply item; a duplicate SID adds nothing', async () => {
    expect((await a(`select app.store_inbound_message('SMnew', '+970582222222', 'sms', 'thanks') as n`))[0]!.n).toBe(1);
    expect((await a(`select app.store_inbound_message('SMnew', '+970582222222', 'sms', 'thanks') as n`))[0]!.n).toBe(0);
    expect(await a(`select household_id, person_id from inbound_messages where sid = 'SMnew'`)).toEqual([{ household_id: hh, person_id: head }]);
    expect(await a(`select kind, status, person_id from review_items where household_id = $1`, [hh])).toEqual([{ kind: 'reply', status: 'open', person_id: head }]);
  });

  it('the kind check accepts reply and still refuses an unknown kind', async () => {
    await expect(a(`insert into review_items (country_id, kind, household_id) values ($1, 'nope', $2)`, [gz, hh])).rejects.toThrow(/kind_check/);
  });
});
