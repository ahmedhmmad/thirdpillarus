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

describe('intake_submissions', () => {
  let db: TestDb;
  let gz: string, eg: string;

  beforeAll(async () => {
    db = await startTestDb();
    await db.migrate();
    const c = await admin<Row>(db.url, `select id, code from countries where code in ('GZ','EG')`);
    gz = c.find((r) => r.code === 'GZ')!.id;
    eg = c.find((r) => r.code === 'EG')!.id;
    await admin(db.url, `insert into intake_submissions (country_id) values ($1), ($2)`, [gz, eg]);
  });
  afterAll(async () => {
    await db.stop();
  });

  it('RLS: a GZ user sees only GZ drafts', async () => {
    const r = await sql<Row>`select country_id from intake_submissions`.execute(db.asRole('app_api', [gz]));
    expect(r.rows.map((x) => x.country_id)).toEqual([gz]);
  });

  it('only draft or submitted, and submitted needs submitted_at', async () => {
    const api = db.asRole('app_api', [gz]);
    await expect(sql`insert into intake_submissions (country_id, status) values (${gz}, 'bogus')`.execute(api)).rejects.toThrow(/check/);
    await expect(sql`insert into intake_submissions (country_id, status) values (${gz}, 'submitted')`.execute(api)).rejects.toThrow(/check/);
  });

  it('RF4: a submitted payload cannot keep the medical answers', async () => {
    const api = db.asRole('app_api', [gz]);
    await expect(sql`insert into intake_submissions (country_id, status, submitted_at, payload) values (${gz}, 'submitted', now(), '{"medical":{}}'::jsonb)`.execute(api)).rejects.toThrow(/check/);
    await sql`insert into intake_submissions (country_id, status, submitted_at, payload) values (${gz}, 'submitted', now(), '{}'::jsonb)`.execute(api);
  });

  it('app_api cannot delete and app_worker has no access', async () => {
    await expect(sql`delete from intake_submissions`.execute(db.asRole('app_api', [gz]))).rejects.toThrow(/permission denied/);
    await expect(sql`select 1 from intake_submissions`.execute(db.asRole('app_worker', [gz]))).rejects.toThrow(/permission denied/);
  });

  it('is audited and the payload is masked', async () => {
    const api = db.asRole('app_api', [gz], '00000000-0000-0000-0000-000000000001');
    await sql`update intake_submissions set payload = '{"secret":"x"}'::jsonb where country_id = ${gz}`.execute(api);
    const rows = await admin<Row>(db.url, `select before, after, changed_fields from audit_log where table_name = 'intake_submissions' order by id desc limit 1`);
    expect(JSON.stringify(rows[0])).not.toContain('secret');
  });
});
