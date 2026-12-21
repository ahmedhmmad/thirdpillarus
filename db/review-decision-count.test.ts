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

/** 0075: review_items.decision_count numbers the decision messages' keys (Phase 4c, Task 3). */
describe('review decision count (0075)', () => {
  let db: TestDb;
  let itemId: string;
  const a = (text: string, params: unknown[] = []) => admin(db.url, text, params);

  beforeAll(async () => {
    db = await startTestDb();
    await migrateThrough(db.url, '0070');
    const gz = (await a(`select id from countries where code = 'GZ'`))[0]!.id;
    const hh = (await a(`insert into households (country_id, status, intake_source, preferred_language) values ($1, 'pending_review', 'staff', 'ar') returning id`, [gz]))[0]!.id;
    itemId = (await a(`insert into review_items (country_id, kind, household_id) values ($1, 'application', $2) returning id`, [gz, hh]))[0]!.id;
    await migrate(db.url);
  });
  afterAll(() => db?.stop());

  it('adds decision_count: int, not null, default 0', async () => {
    expect(await a(`select data_type, is_nullable, column_default from information_schema.columns where table_name = 'review_items' and column_name = 'decision_count'`))
      .toEqual([{ data_type: 'integer', is_nullable: 'NO', column_default: '0' }]);
  });

  it('an existing review item survives with decision_count 0', async () => {
    expect(await a(`select kind, status, decision_count from review_items where id = $1`, [itemId])).toEqual([{ kind: 'application', status: 'open', decision_count: 0 }]);
  });

  it('not null holds', async () => {
    await expect(a(`update review_items set decision_count = null where id = $1`, [itemId])).rejects.toThrow(/null/);
  });
});
