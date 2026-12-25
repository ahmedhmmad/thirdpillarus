import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { startTestDb, type TestDb } from '@bms/test-db';

/** 0045: the API's download check (Phase 4a, Task 8). Its export alert is now part of the misuse check (0116, misuse-alerts.test.ts). */
describe('export download check (0045)', () => {
  let db: TestDb;
  let eg: string;
  const U = '00000000-0000-0000-0000-0000000000b1'; // the exporter
  const A1 = '00000000-0000-0000-0000-0000000000b2'; // an active System Admin
  const A2 = '00000000-0000-0000-0000-0000000000b3'; // a deactivated System Admin
  const O = '00000000-0000-0000-0000-0000000000b4'; // someone else

  /** Runs statements on one connection with app.user_id set. */
  async function as<T extends pg.QueryResultRow>(user: string | null, text: string, params: unknown[] = []): Promise<T[]> {
    const c = new pg.Client({ connectionString: db.url });
    await c.connect();
    try {
      if (user) await c.query(`select set_config('app.user_id', $1, false)`, [user]);
      return (await c.query<T>(text, params)).rows;
    } finally {
      await c.end();
    }
  }

  beforeAll(async () => {
    db = await startTestDb();
    await db.migrate();
    eg = (await as<{ id: string }>(null, `select id from countries where code = 'EG'`))[0]!.id;
    await as(null, `insert into users (id, email, name_en) values ($1,'e1@example.org','E One'), ($2,'e2@example.org','E Two'), ($3,'e3@example.org','E Three'), ($4,'e4@example.org','E Four')`, [U, A1, A2, O]);
    await as(null, `update users set deactivated_at = now() where id = $1`, [A2]);
    await as(null, `insert into user_country_roles (user_id, country_id, role) values ($1,$3,'system_admin'), ($2,$3,'system_admin'), ($4,$3,'country_manager')`, [A1, A2, eg, U]);
  });
  afterAll(() => db?.stop());

  it('the download guard answers only for the requester\'s own export', async () => {
    const [x] = await as<{ id: string }>(null,
      `insert into report_exports (kind, country_ids, required_any, params, lang, display_time_zone, file_name, data_as_of, schema_version, requested_by)
       values ('dashboard', array[$1]::uuid[], array['export'], '{}'::jsonb, 'en', 'UTC', 'x.pdf', now(), 1, $2) returning id`, [eg, U]);
    const g = (user: string | null) => as<{ ok: boolean; error: string | null }>(user, `select ok, error from app.report_export_guard_api($1)`, [x!.id]);
    expect(await g(O)).toEqual([{ ok: false, error: 'export_not_found' }]);
    expect(await g(null)).toEqual([{ ok: false, error: 'export_not_found' }]);
    expect(await g(U)).toEqual([{ ok: true, error: null }]); // the manager holds export in Egypt
  });
});
