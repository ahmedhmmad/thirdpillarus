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

/** 0109: a family nobody follows up has no case worker; the public form's system user is one only in created_by. */
describe('case worker of public applications (0109)', () => {
  const SYSTEM = '00000000-0000-0000-0000-00000000b4b0';
  let db: TestDb;
  let gz: string, worker: string, publicFamily: string, staffFamily: string, visit: string;
  const a = (text: string, params: unknown[] = []) => admin(db.url, text, params);

  beforeAll(async () => {
    db = await startTestDb();
    await migrateThrough(db.url, '0108');
    gz = (await a(`select id from countries where code = 'GZ'`))[0]!.id;
    worker = (await a(`insert into users (email, name_en) values ('cw@example.org', 'Worker') returning id`))[0]!.id;
    const add = async (source: string, user: string) => (await a(
      `insert into households (country_id, status, intake_source, preferred_language, case_worker_id, created_by) values ($1, 'pending_review', $2, 'ar', $3, $3) returning id`, [gz, source, user]))[0]!.id;
    publicFamily = await add('public_link', SYSTEM);
    staffFamily = await add('staff', worker);
    visit = (await a(
      `insert into home_match_reviews (country_id, household_a, household_b, strength, status, assigned_to, address_hash_a, address_hash_b)
       values ($1, least($2::uuid, $3::uuid), greatest($2::uuid, $3::uuid), 'high', 'visit', $4, 'a', 'b') returning id`, [gz, publicFamily, staffFamily, SYSTEM]))[0]!.id;
    await migrate(db.url);
  });
  afterAll(() => db?.stop());

  it('clears the system user as case worker and keeps created_by; staff families are untouched', async () => {
    expect(await a(`select id, case_worker_id, created_by from households where id = any($1::uuid[]) order by intake_source`, [[publicFamily, staffFamily]])).toEqual([
      { id: publicFamily, case_worker_id: null, created_by: SYSTEM },
      { id: staffFamily, case_worker_id: worker, created_by: worker },
    ]);
  });

  it('a same-home visit given to the system user has nobody', async () => {
    expect(await a(`select assigned_to, status from home_match_reviews where id = $1`, [visit])).toEqual([{ assigned_to: null, status: 'visit' }]);
  });

  it('the change is in the audit log', async () => {
    expect(await a(`select before->>'case_worker_id' as was, after->>'case_worker_id' as now, user_id from audit_log where table_name = 'households' and action = 'UPDATE' and row_id = $1`, [publicFamily]))
      .toEqual([{ was: SYSTEM, now: null, user_id: null }]);
  });

  it('row-level security still holds for the table owner', async () => {
    expect(await a(`select relrowsecurity, relforcerowsecurity from pg_class where oid = 'public.households'::regclass`)).toEqual([{ relrowsecurity: true, relforcerowsecurity: true }]);
  });
});
