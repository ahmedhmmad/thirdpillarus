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

describe('review items, enrollments and assessment reviews', () => {
  let db: TestDb;
  let gz: string, eg: string, household: string, person: string, program: string;
  const U = '00000000-0000-0000-0000-000000000001';

  beforeAll(async () => {
    db = await startTestDb();
    await db.migrate();
    const c = await admin<Row>(db.url, `select id, code from countries where code in ('GZ','EG')`);
    gz = c.find((r) => r.code === 'GZ')!.id;
    eg = c.find((r) => r.code === 'EG')!.id;
    household = (await admin<Row>(db.url, `insert into households (country_id, status, intake_source, preferred_language) values ($1,'pending_review','staff','ar') returning id`, [gz]))[0]!.id;
    person = (await admin<Row>(db.url, `insert into persons (country_id, household_id, role_in_household, name_en) values ($1,$2,'head','Head') returning id`, [gz, household]))[0]!.id;
    program = (await admin<Row>(db.url, `insert into programs (code, name_ar, name_en) values ('P','p','p') returning id`))[0]!.id;
  });
  afterAll(async () => {
    await db.stop();
  });

  it('allows one open item per household and kind, and one open zakat_review per person', async () => {
    const ins = (kind: string, p: string | null) => admin(db.url, `insert into review_items (country_id, kind, household_id, person_id) values ($1,$2,$3,$4)`, [gz, kind, household, p]);
    await ins('application', null);
    await expect(ins('application', null)).rejects.toThrow(/duplicate key/);
    await ins('missing_documents', null);
    await ins('zakat_review', person);
    await expect(ins('zakat_review', person)).rejects.toThrow(/duplicate key/);
    await expect(ins('zakat_review', null)).rejects.toThrow(/check constraint/);
    await expect(ins('bogus', null)).rejects.toThrow(/check constraint/);
    // a done item no longer blocks a new open one
    await admin(db.url, `update review_items set status = 'done', decided_at = now() where kind = 'application' and household_id = $1`, [household]);
    await ins('application', null);
    await expect(admin(db.url, `update review_items set status = 'done' where kind = 'missing_documents'`)).rejects.toThrow(/check constraint/); // done needs decided_at
  });

  it('keeps the rows of one country from a session of another, for all three tables', async () => {
    const [it] = await admin<Row>(db.url, `select id from review_items limit 1`);
    await admin(db.url, `insert into enrollments (country_id, household_id, program_id, status, review_item_id) values ($1,$2,$3,'active',$4)`, [gz, household, program, it!.id]);
    const own = db.asRole('app_api', [gz], U);
    const other = db.asRole('app_api', [eg], U);
    for (const t of ['review_items', 'enrollments']) {
      expect((await sql`select 1 from ${sql.table(t)}`.execute(own)).rows.length).toBeGreaterThan(0);
      expect((await sql`select 1 from ${sql.table(t)}`.execute(other)).rows).toEqual([]);
    }
    expect((await sql`select 1 from assessment_reviews`.execute(other)).rows).toEqual([]);
    await expect(sql`insert into review_items (country_id, kind, household_id) values (${gz}::uuid, 'application', ${household}::uuid)`.execute(other)).rejects.toThrow(/row-level security/);
    // an enrollment of a household can be removed by the API (undo), only inside its country
    expect(Number((await sql`delete from enrollments where household_id = ${household}::uuid`.execute(other)).numAffectedRows)).toBe(0);
    expect(Number((await sql`delete from enrollments where household_id = ${household}::uuid`.execute(own)).numAffectedRows)).toBe(1);
  });

  it('is audited', async () => {
    const t = await admin<Row>(db.url, `select distinct table_name from audit_log where table_name in ('review_items', 'enrollments')`);
    expect(t.map((r) => r.table_name).sort()).toEqual(['enrollments', 'review_items']);
  });

  it('the worker reads no review table directly and can only call mark_expired_for_review', async () => {
    const w = db.asRole('app_worker');
    for (const t of ['review_items', 'enrollments', 'assessment_reviews']) {
      await expect(sql`select 1 from ${sql.table(t)}`.execute(w)).rejects.toThrow(/permission denied/i);
    }
    await expect(sql`insert into review_items (country_id, kind, household_id) values (${gz}::uuid, 'application', ${household}::uuid)`.execute(w)).rejects.toThrow(/permission denied/i);
    const hooks = db.asRole('app_hooks');
    await expect(sql`select app.mark_expired_for_review()`.execute(hooks)).rejects.toThrow(/permission denied/i);
    const api = db.asRole('app_api', [gz], U);
    await expect(sql`select app.mark_expired_for_review()`.execute(api)).rejects.toThrow(/permission denied/i);
    expect(Number((await sql<{ n: number }>`select app.mark_expired_for_review() as n`.execute(w)).rows[0]!.n)).toBe(0); // nobody has an expired determination here
  });
});
