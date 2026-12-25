import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { startTestDb, type TestDb } from '@bms/test-db';
import { NOT_A_FAMILY, ROWS_DELETED, ROWS_STAY, SOME_ROWS_DELETED } from './erasure-columns';

describe('every table and column has a decision for the deletion of a family (erasure-columns.ts)', () => {
  let db: TestDb;
  let real: Map<string, string[]>;
  beforeAll(async () => {
    db = await startTestDb();
    await db.migrate();
    const c = new pg.Client({ connectionString: db.url });
    await c.connect();
    const rows = (await c.query(`select c.relname as t, array_agg(a.attname::text order by a.attnum) as cols from pg_class c join pg_attribute a on a.attrelid = c.oid
      where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p') and a.attnum > 0 and not a.attisdropped group by 1`)).rows as Array<{ t: string; cols: string[] }>;
    await c.end();
    real = new Map(rows.map((r) => [r.t, r.cols]));
  });
  afterAll(() => db?.stop());

  it('lists every table once', () => {
    const listed = [...ROWS_DELETED, ...Object.keys(SOME_ROWS_DELETED), ...Object.keys(ROWS_STAY), ...NOT_A_FAMILY];
    expect(listed.filter((t, i) => listed.indexOf(t) !== i)).toEqual([]);
    expect(listed.sort()).toEqual([...real.keys()].sort());
  });

  it('lists every column of the rows that stay', () => {
    for (const [t, { cleared, kept }] of Object.entries(ROWS_STAY)) {
      expect({ t, columns: `${cleared} ${kept}`.trim().split(/\s+/).sort() }).toEqual({ t, columns: [...real.get(t)!].sort() });
    }
  });
});
