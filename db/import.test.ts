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

describe('import tables', () => {
  let db: TestDb;
  let gz: string, eg: string, batch: string;

  beforeAll(async () => {
    db = await startTestDb();
    await db.migrate();
    const c = await admin<Row>(db.url, `select id, code from countries where code in ('GZ','EG')`);
    gz = c.find((r) => r.code === 'GZ')!.id;
    eg = c.find((r) => r.code === 'EG')!.id;
    batch = (await admin<Row>(db.url, `insert into import_batches (country_id, file_name, sha256, mapping, row_count) values ($1,'f.csv','x','{}'::jsonb,1) returning id`, [gz]))[0]!.id;
  });
  afterAll(async () => {
    await db.stop();
  });

  it('checks statuses and keeps the commit request whole', async () => {
    await expect(admin(db.url, `update import_batches set status = 'bogus' where id = $1`, [batch])).rejects.toThrow(/check constraint/);
    await expect(admin(db.url, `update import_batches set commit_requested_at = now() where id = $1`, [batch])).rejects.toThrow(/check constraint/); // needs commit_requested_by too
    await expect(
      admin(db.url, `insert into import_rows (batch_id, country_id, row_number, household_key, raw, status, person_id) values ($1,$2,2,'H','{}'::jsonb,'maybe',gen_random_uuid())`, [batch, gz]),
    ).rejects.toThrow(/check constraint/);
  });

  it('is country-scoped for the API and closed to the worker', async () => {
    await admin(db.url, `insert into import_rows (batch_id, country_id, row_number, household_key, raw, status, person_id) values ($1,$2,2,'H','{}'::jsonb,'ok',gen_random_uuid())`, [batch, gz]);
    const own = db.asRole('app_api', [gz]);
    const other = db.asRole('app_api', [eg]);
    const worker = db.asRole('app_worker');
    for (const t of ['import_batches', 'import_rows']) {
      expect((await sql`select 1 from ${sql.table(t)}`.execute(own)).rows.length).toBe(1);
      expect((await sql`select 1 from ${sql.table(t)}`.execute(other)).rows.length).toBe(0);
      await expect(sql`select 1 from ${sql.table(t)}`.execute(worker)).rejects.toThrow(/permission denied/);
    }
    await expect(
      sql`insert into import_batches (country_id, file_name, sha256, mapping, row_count) values (${gz}::uuid, 'f', 'x', '{}'::jsonb, 0)`.execute(other),
    ).rejects.toThrow(/row-level security/);
  });

  it('masks the sealed ID columns in the audit log', async () => {
    await admin(
      db.url,
      `insert into import_rows (batch_id, country_id, row_number, household_key, raw, status, person_id, id_enc, id_last4, id_hmac) values ($1,$2,3,'H','{}'::jsonb,'ok',gen_random_uuid(), '\\x0102', '4567', '\\x0304')`,
      [batch, gz],
    );
    const a = await admin<Row>(db.url, `select after, changed_fields from audit_log where table_name = 'import_rows' and row_id = (select id::text from import_rows where row_number = 3)`);
    expect(a).toHaveLength(1);
    expect(Object.keys(a[0]!.after)).not.toEqual(expect.arrayContaining(['id_enc']));
    for (const k of ['id_enc', 'id_hmac', 'id_last4']) expect(a[0]!.after).not.toHaveProperty(k);
    expect(a[0]!.changed_fields).toEqual(expect.arrayContaining(['id_enc', 'id_hmac']));
  });
});
