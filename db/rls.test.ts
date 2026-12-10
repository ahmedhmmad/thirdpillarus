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

describe('country RLS', () => {
  let db: TestDb;
  let gz: string, wb: string, eg: string;
  const U = 'aaaaaaaa-0000-0000-0000-000000000001';
  const U2 = 'aaaaaaaa-0000-0000-0000-000000000002';

  beforeAll(async () => {
    db = await startTestDb();
    await db.migrate();
    const c = await admin<Row>(db.url, `select id, code from countries where code in ('GZ','WB','EG')`);
    const id = (code: string) => c.find((r) => r.code === code)!.id as string;
    [gz, wb, eg] = [id('GZ'), id('WB'), id('EG')];
    await admin(db.url, `insert into users (id, email, name_en) values ($1,'u1@x.org','U1'), ($2,'u2@x.org','U2')`, [U, U2]);
    for (const [u, cid] of [[U, gz], [U, wb], [U2, eg]] as const) {
      await admin(db.url, `insert into user_country_roles (user_id, country_id, role) values ($1,$2,'case_worker')`, [u, cid]);
      await admin(db.url, `insert into user_permission_overrides (user_id, country_id, permission, effect) values ($1,$2,'x.y','grant')`, [u, cid]);
    }
    const p = await admin<Row>(db.url, `insert into programs (code, name_ar, name_en) values ('P1','ب','P') returning id`);
    for (const cid of [gz, wb, eg]) await admin(db.url, `insert into program_countries (program_id, country_id) values ($1,$2)`, [p[0]!.id, cid]);
  });
  afterAll(async () => {
    await db.stop();
  });

  const count = async (d: ReturnType<TestDb['asRole']>, t: string) =>
    Number(((await sql<{ n: string }>`select count(*)::int as n from ${sql.table(t)}`.execute(d)).rows[0]!).n);

  it('user scoped to GZ+WB sees both, not EG', async () => {
    const api = db.asRole('app_api', [gz, wb]);
    for (const t of ['user_country_roles', 'user_permission_overrides', 'program_countries']) {
      const rows = (await sql<Row>`select country_id from ${sql.table(t)}`.execute(api)).rows;
      expect(rows.map((r) => r.country_id).sort()).toEqual([gz, wb].sort());
    }
  });

  it('no country setting sees nothing', async () => {
    const api = db.asRole('app_api');
    for (const t of ['user_country_roles', 'user_permission_overrides', 'program_countries']) {
      expect(await count(api, t)).toBe(0);
    }
  });

  it('staff_country_ids parses csv, empty and unset', async () => {
    const c = new pg.Client({ connectionString: db.url });
    await c.connect();
    try {
      expect((await c.query(`select cardinality(app.staff_country_ids()) n`)).rows[0].n).toBe(0);
      await c.query(`select set_config('app.country_ids', '', false)`);
      expect((await c.query(`select cardinality(app.staff_country_ids()) n`)).rows[0].n).toBe(0);
      await c.query(`select set_config('app.country_ids', $1, false)`, [`${gz},${wb}`]);
      expect((await c.query(`select cardinality(app.staff_country_ids()) n`)).rows[0].n).toBe(2);
    } finally {
      await c.end();
    }
  });

  it('policy evaluates staff_country_ids once (InitPlan)', async () => {
    const api = db.asRole('app_api', [gz, wb]);
    const plan = (await sql<Row>`explain select * from user_country_roles`.execute(api)).rows.map((r) => r['QUERY PLAN']).join('\n');
    expect(plan).toContain('InitPlan');
  });

  it('cannot insert or move a row into another country', async () => {
    const api = db.asRole('app_api', [gz]);
    await expect(
      sql`insert into user_country_roles (user_id, country_id, role) values (${U2}, ${eg}, 'view_only')`.execute(api),
    ).rejects.toThrow(/row-level security/);
    await sql`insert into user_country_roles (user_id, country_id, role) values (${U2}, ${gz}, 'view_only')`.execute(api);
    await expect(
      sql`update user_country_roles set country_id = ${eg} where user_id = ${U2} and country_id = ${gz}`.execute(api),
    ).rejects.toThrow(/row-level security/);
    // EG rows are invisible to update
    const r = await sql`update user_country_roles set role = 'view_only' where country_id = ${eg}`.execute(api);
    expect(Number(r.numAffectedRows)).toBe(0);
  });

  it('app.user_country_ids returns own countries regardless of RLS', async () => {
    const api = db.asRole('app_api'); // no country scope
    const r = await sql<{ ids: string[] }>`select app.user_country_ids(${U}) as ids`.execute(api);
    expect([...r.rows[0]!.ids].sort()).toEqual([gz, wb].sort());
    const none = await sql<{ ids: string[] }>`select app.user_country_ids(${'bbbbbbbb-0000-0000-0000-000000000009'}) as ids`.execute(api);
    expect(none.rows[0]!.ids).toEqual([]);
  });

  it('DELETE of another country row affects 0 rows; own country row is deleted', async () => {
    // app_api has no DELETE grant by design; grant temporarily to exercise the policy.
    await admin(db.url, `grant delete on user_permission_overrides to app_api`);
    try {
      const api = db.asRole('app_api', [gz]);
      const other = await sql`delete from user_permission_overrides where country_id = ${eg}`.execute(api);
      expect(Number(other.numAffectedRows)).toBe(0);
      const own = await sql`delete from user_permission_overrides where country_id = ${gz}`.execute(api);
      expect(Number(own.numAffectedRows)).toBe(1);
    } finally {
      await admin(db.url, `revoke delete on user_permission_overrides from app_api`);
      await admin(db.url, `insert into user_permission_overrides (user_id, country_id, permission, effect) values ($1,$2,'x.y','grant')`, [U, gz]);
    }
  });

  it('WITH CHECK on user_permission_overrides blocks other-country insert and move', async () => {
    const api = db.asRole('app_api', [gz]);
    await expect(
      sql`insert into user_permission_overrides (user_id, country_id, permission, effect) values (${U2}, ${eg}, 'a.b', 'grant')`.execute(api),
    ).rejects.toThrow(/row-level security/);
    await expect(
      sql`update user_permission_overrides set country_id = ${eg} where user_id = ${U} and country_id = ${gz}`.execute(api),
    ).rejects.toThrow(/row-level security/);
  });

  it('app_worker cannot read the scoped tables nor execute user_country_ids', async () => {
    const w = db.asRole('app_worker', [gz, wb, eg]);
    for (const t of ['user_country_roles', 'user_permission_overrides', 'program_countries']) {
      await expect(sql`select 1 from ${sql.table(t)}`.execute(w)).rejects.toThrow(/permission denied/);
    }
    await expect(sql`select app.user_country_ids(${U})`.execute(w)).rejects.toThrow(/permission denied/);
  });

  it('audit trigger still works with RLS on', async () => {
    const api = db.asRole('app_api', [gz]);
    await sql`insert into user_country_roles (user_id, country_id, role) values (${U2}, ${gz}, 'finance')`.execute(api);
    const rows = await admin<Row>(db.url, `select 1 from audit_log where table_name='user_country_roles' and action='INSERT' and after->>'role'='finance'`);
    expect(rows.length).toBe(1);
  });
});
