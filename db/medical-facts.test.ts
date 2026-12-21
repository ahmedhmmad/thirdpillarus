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

/** 0081: app.rule_medical_facts is the only definer that reads medical_needs, and it checks `medical` itself. */
describe('rule medical facts', () => {
  let db: TestDb;
  let gz: string, household: string;
  beforeAll(async () => {
    db = await startTestDb();
    await db.migrate();
    gz = (await admin<Row>(db.url, `select id from countries where code = 'GZ'`))[0]!.id;
    household = (await admin<Row>(db.url, `insert into households (country_id, status, intake_source, preferred_language) values ($1,'active','staff','ar') returning id`, [gz]))[0]!.id;
    const person = (await admin<Row>(db.url, `insert into persons (country_id, household_id, role_in_household, name_en) values ($1,$2,'head','Head') returning id`, [gz, household]))[0]!.id;
    await admin(db.url, `insert into medical_needs (country_id, person_id, conditions, urgency, evacuated) values ($1,$2,'{" Lung Cancer","Cancer"}','urgent',true)`, [gz, person]);
  });
  afterAll(async () => {
    await db.stop();
  });
  const call = (ids: string) => {
    const api = db.asRole('app_api', [gz]);
    return api.transaction().execute(async (tx) => {
      await sql`select set_config('app.medical_country_ids', ${ids}, true)`.execute(tx);
      return (await sql<Row>`select has_condition, matched_terms, evacuated, urgency from app.rule_medical_facts(${[household]}::uuid[], ${['cancer', 'amputee']}::text[])`.execute(tx)).rows;
    });
  };

  it('a caller with medical gets flags and only the matching rule terms, never the free text', async () => {
    expect(await call(gz)).toEqual([{ has_condition: true, matched_terms: ['cancer'], evacuated: true, urgency: 'urgent' }]);
  });

  it('a caller without medical gets nothing', async () => {
    expect(await call('')).toEqual([]);
  });

  it('no other app_owner definer can read medical_needs', async () => {
    await admin(db.url, `set role app_owner; create function app.t_peek() returns bigint language sql security definer set search_path = pg_catalog as $$ select count(*) from public.medical_needs $$; reset role;`);
    expect((await admin<Row>(db.url, `select app.t_peek() n`))[0]!.n).toBe('0');
    expect((await admin<Row>(db.url, `select count(*)::int n from medical_needs`))[0]!.n).toBe(1);
    const owners = await admin<Row>(db.url, `select p.proname from pg_proc p join pg_roles r on r.oid = p.proowner where r.rolname = 'app_medical_facts'`);
    expect(owners.map((o) => o.proname).sort()).toEqual(['rule_medical_facts', 'worker_medical_facts']);
  });

  it('the worker reader returns flags and matched rule terms only, never the free text', async () => {
    const rows = await db.asRole('app_worker').transaction().execute(async (tx) =>
      (await sql<Row>`select * from app.worker_medical_facts(${[household]}::uuid[], ${['cancer', 'amputee']}::text[])`.execute(tx)).rows);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toEqual({ person_id: expect.any(String), has_condition: true, matched_terms: ['cancer'], evacuated: true, evacuated_on: null, urgency: 'urgent' });
    expect(JSON.stringify(rows)).not.toMatch(/lung/i);
  });

  it('only the worker can execute the worker reader', async () => {
    const roles = await admin<Row>(db.url, `select rolname, has_function_privilege(rolname, 'app.worker_medical_facts(uuid[], text[])', 'execute') ok
      from pg_roles where rolname in ('app_api', 'app_public', 'app_hooks', 'app_migrator', 'app_owner', 'app_worker') order by rolname`);
    expect(roles.filter((r) => r.ok).map((r) => r.rolname)).toEqual(['app_worker']);
    await expect(db.asRole('app_api', [gz]).transaction().execute((tx) =>
      sql`select * from app.worker_medical_facts(${[household]}::uuid[], '{}'::text[])`.execute(tx))).rejects.toThrow(/permission denied/i);
  });
});
