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

describe('families schema', () => {
  let db: TestDb;
  let gz: string, wb: string, eg: string;
  const hh: Record<string, string> = {};

  const addHousehold = async (country: string) =>
    (await admin<Row>(db.url, `insert into households (country_id, status, intake_source, preferred_language) values ($1,'draft','staff','ar') returning id`, [country]))[0]!.id as string;

  beforeAll(async () => {
    db = await startTestDb();
    await db.migrate();
    const c = await admin<Row>(db.url, `select id, code from countries where code in ('GZ','WB','EG')`);
    const id = (code: string) => c.find((r) => r.code === code)!.id as string;
    [gz, wb, eg] = [id('GZ'), id('WB'), id('EG')];
    for (const [k, cid] of [['gz', gz], ['wb', wb], ['eg', eg]] as const) {
      hh[k] = await addHousehold(cid);
      await admin(db.url, `insert into persons (country_id, household_id, role_in_household, name_en) values ($1,$2,'head',$3)`, [cid, hh[k], `P-${k}`]);
    }
  });
  afterAll(async () => {
    await db.stop();
  });

  it('RLS: GZ user sees GZ persons only; GZ+WB sees both, not EG', async () => {
    const one = await sql<Row>`select country_id from persons`.execute(db.asRole('app_api', [gz]));
    expect(one.rows.map((r) => r.country_id)).toEqual([gz]);
    const two = await sql<Row>`select country_id from persons`.execute(db.asRole('app_api', [gz, wb]));
    expect(two.rows.map((r) => r.country_id).sort()).toEqual([gz, wb].sort());
    const hs = await sql<Row>`select country_id from households`.execute(db.asRole('app_api', [gz, wb]));
    expect(hs.rows.map((r) => r.country_id)).not.toContain(eg);
  });

  it('app_api cannot delete from any families table', async () => {
    const api = db.asRole('app_api', [gz]);
    for (const t of ['households', 'persons', 'person_relations', 'household_links', 'phone_numbers', 'person_contacts', 'case_notes']) {
      await expect(sql`delete from ${sql.table(t)}`.execute(api)).rejects.toThrow(/permission denied/);
    }
  });

  it('app_worker has no access', async () => {
    const w = db.asRole('app_worker', [gz]);
    await expect(sql`select 1 from persons`.execute(w)).rejects.toThrow(/permission denied/);
  });

  it('name_search is the normalized name', async () => {
    const api = db.asRole('app_api', [gz]);
    await sql`insert into persons (country_id, household_id, role_in_household, name_ar) values (${gz}, ${hh.gz}, 'child', 'عبد الله')`.execute(api);
    const r = await sql<Row>`select name_search = app.normalize_name('عبدالله') as ok from persons where name_ar = 'عبد الله'`.execute(api);
    expect(r.rows[0]!.ok).toBe(true);
  });

  it('requires at least one name', async () => {
    const api = db.asRole('app_api', [gz]);
    await expect(
      sql`insert into persons (country_id, household_id, role_in_household) values (${gz}, ${hh.gz}, 'child')`.execute(api),
    ).rejects.toThrow(/check constraint/);
  });

  it('check lists reject unknown values', async () => {
    const api = db.asRole('app_api', [gz]);
    await expect(
      sql`insert into households (country_id, status, intake_source, preferred_language) values (${gz}, 'bogus', 'staff', 'ar')`.execute(api),
    ).rejects.toThrow(/check constraint/);
  });

  it('next_ref_code counts per country', async () => {
    const api = db.asRole('app_api', [gz, eg]);
    const next = async (c: string) => (await sql<{ c: string }>`select app.next_ref_code(${c}::uuid) as c`.execute(api)).rows[0]!.c;
    expect(await next(gz)).toBe('TP-GZ-00001');
    expect(await next(gz)).toBe('TP-GZ-00002');
    expect(await next(eg)).toBe('TP-EG-00001');
    await expect(sql`select app.next_ref_code(${gz}::uuid)`.execute(db.asRole('app_worker'))).rejects.toThrow(/permission denied/);
  });

  it('next_ref_code refuses a country outside the session scope and leaves the counter alone', async () => {
    const counter = async () =>
      (await admin<Row>(db.url, `select next from ref_code_counters where country_id = $1`, [eg])).map((r) => r.next);
    const before = await counter();
    const gzOnly = db.asRole('app_api', [gz]);
    await expect(sql`select app.next_ref_code(${eg}::uuid)`.execute(gzOnly)).rejects.toMatchObject({
      code: '42501',
      message: expect.stringContaining('country not in session scope'),
    });
    await expect(sql`select app.next_ref_code(${eg}::uuid)`.execute(db.asRole('app_api'))).rejects.toMatchObject({ code: '42501' });
    expect(await counter()).toEqual(before);
  });

  it('audit of a person insert hides id_number_enc and id_hmac values', async () => {
    const api = db.asRole('app_api', [gz]);
    const p = await sql<Row>`insert into persons (country_id, household_id, role_in_household, name_en, id_number_enc, id_last4, id_hmac)
      values (${gz}, ${hh.gz}, 'spouse', 'Audit Probe', '\\xdeadbeef'::bytea, '1234', '\\xcafebabe'::bytea) returning id`.execute(api);
    const rows = await admin<Row>(db.url, `select * from audit_log where table_name='persons' and row_id=$1`, [p.rows[0]!.id]);
    expect(rows).toHaveLength(1);
    const a = rows[0]!;
    expect(a.changed_fields).toContain('id_number_enc');
    expect(a.changed_fields).toContain('id_hmac');
    expect(a.after).not.toHaveProperty('id_number_enc');
    expect(a.after).not.toHaveProperty('id_hmac');
    expect(JSON.stringify(a)).not.toMatch(/deadbeef|3q2\+7w|cafebabe|yv66vg/i);
  });

  it('phone_numbers is global: select and insert, no delete, unique e164', async () => {
    const api = db.asRole('app_api', [gz]);
    await sql`insert into phone_numbers (e164) values ('+970599000001')`.execute(api);
    await expect(sql`insert into phone_numbers (e164) values ('+970599000001')`.execute(api)).rejects.toThrow(/unique/);
    const other = await sql<Row>`select e164 from phone_numbers`.execute(db.asRole('app_api', [eg]));
    expect(other.rows).toHaveLength(1);
  });

  it('every families table is audited', async () => {
    const r = await admin<Row>(
      db.url,
      `select c.relname from pg_trigger t join pg_class c on c.oid = t.tgrelid where t.tgname = 'audit_row' and c.relname = any($1)`,
      [['households', 'persons', 'person_relations', 'household_links', 'phone_numbers', 'person_contacts', 'case_notes']],
    );
    expect(r).toHaveLength(7);
  });
});
