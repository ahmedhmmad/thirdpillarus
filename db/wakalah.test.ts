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

describe('wakalah schema', () => {
  let db: TestDb;
  let gz: string, wb: string;
  let person: string;
  let row: string;
  const insert = (extra = '', cols = 'scopes', vals = `array['orphan']`) =>
    admin<Row>(db.url, `insert into wakalah_authorizations (country_id, person_id, signed_by_person_id, ${cols}, wording_version, consent_method, staff_user_id ${extra ? ', ' + extra.split('|')[0] : ''})
      values ($1,$2,$2, ${vals}, 'v1', 'signature', gen_random_uuid() ${extra ? ', ' + extra.split('|')[1] : ''}) returning id`, [gz, person]);

  beforeAll(async () => {
    db = await startTestDb();
    await db.migrate();
    const c = await admin<Row>(db.url, `select id, code from countries where code in ('GZ','WB')`);
    gz = c.find((r) => r.code === 'GZ')!.id;
    wb = c.find((r) => r.code === 'WB')!.id;
    const [hh] = await admin<Row>(db.url, `insert into households (country_id, status, intake_source, preferred_language) values ($1,'draft','staff','ar') returning id`, [gz]);
    [person] = (await admin<Row>(db.url, `insert into persons (country_id, household_id, role_in_household, name_en) values ($1,$2,'head','P') returning id`, [gz, hh!.id])).map((r) => r.id);
    row = (await insert())[0]!.id;
  });
  afterAll(() => db?.stop());

  it('refuses empty scopes, unknown scopes, other without a project, and verbal consent without two witnesses', async () => {
    await expect(insert('', 'scopes', `'{}'`)).rejects.toMatchObject({ code: '23514' });
    await expect(insert('', 'scopes', `array['zakat']`)).rejects.toMatchObject({ code: '23514' });
    await expect(insert('', 'scopes', `array['other']`)).rejects.toMatchObject({ code: '23514' });
    await expect(admin(db.url, `insert into wakalah_authorizations (country_id, person_id, signed_by_person_id, scopes, wording_version, consent_method, witness_name, staff_user_id)
      values ($1,$2,$2,array['rent'],'v1','verbal_witness','W', gen_random_uuid())`, [gz, person])).rejects.toMatchObject({ code: '23514' });
  });

  it('lets only the three revoke columns change, once', async () => {
    await expect(admin(db.url, `update wakalah_authorizations set scopes = array['rent'] where id = $1`, [row])).rejects.toMatchObject({ code: '42501' });
    await expect(admin(db.url, `delete from wakalah_authorizations where id = $1`, [row])).rejects.toMatchObject({ code: '42501' });
    await expect(sql`update wakalah_authorizations set scopes = array['rent']`.execute(db.asRole('app_api', [gz]))).rejects.toMatchObject({ code: '42501' });
    const api = db.asRole('app_api', [gz], '00000000-0000-0000-0000-000000000001');
    await sql`update wakalah_authorizations set revoked_at = now(), revoked_by = ${'00000000-0000-0000-0000-000000000001'}::uuid, revoke_reason = 'x' where id = ${row}::uuid`.execute(api);
    await expect(admin(db.url, `update wakalah_authorizations set revoke_reason = 'y' where id = $1`, [row])).rejects.toMatchObject({ code: '42501' });
  });

  it('is bound to the country and closed to the worker', async () => {
    const other = db.asRole('app_api', [wb]);
    expect((await sql`select id from wakalah_authorizations`.execute(other)).rows).toHaveLength(0);
    await expect(sql`select id from wakalah_authorizations`.execute(db.asRole('app_worker', [gz]))).rejects.toMatchObject({ code: '42501' });
  });

  it('has a global scope-use table readable by the api (seeded by 0030_assistance)', async () => {
    expect((await sql`select * from wakalah_scope_uses where scope = 'rent'`.execute(db.asRole('app_api', [gz]))).rows).toHaveLength(5);
  });
});
