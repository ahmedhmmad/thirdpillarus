import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { sql } from 'kysely';
import { startTestDb, type TestDb } from '@bms/test-db';

describe('recheck schema', () => {
  let db: TestDb;
  let gz: string, wb: string;
  const U1 = 'aaaaaaaa-0000-0000-0000-000000000001';
  const U2 = 'aaaaaaaa-0000-0000-0000-000000000002';
  const admin = async <T extends pg.QueryResultRow>(text: string, params: unknown[] = []) => {
    const c = new pg.Client({ connectionString: db.url });
    await c.connect();
    try {
      return (await c.query<T>(text, params)).rows;
    } finally {
      await c.end();
    }
  };

  beforeAll(async () => {
    db = await startTestDb();
    await db.migrate();
    const c = await admin<{ id: string; code: string }>(`select id, code from countries where code in ('GZ','WB')`);
    gz = c.find((r) => r.code === 'GZ')!.id;
    wb = c.find((r) => r.code === 'WB')!.id;
    await admin(`insert into users (id, email, name_en) values ($1,'a@x.org','A'),($2,'b@x.org','B')`, [U1, U2]);
    await admin(`insert into staff_notifications (user_id, country_id, kind, payload) values ($1,$2,'zakat_changes','{}'),($1,$3,'zakat_changes','{}'),($4,$2,'zakat_changes','{}')`, [U1, gz, wb, U2]);
  });
  afterAll(() => db.stop());

  it('staff_notifications: a user sees only their own notices in their open countries, and can change only read_at', async () => {
    const mine = await sql<{ country_id: string }>`select country_id from staff_notifications`.execute(db.asRole('app_api', [gz], U1));
    expect(mine.rows.map((r) => r.country_id)).toEqual([gz]);
    const both = await sql`select 1 from staff_notifications`.execute(db.asRole('app_api', [gz, wb], U1));
    expect(both.rows).toHaveLength(2);
    await sql`update staff_notifications set read_at = now()`.execute(db.asRole('app_api', [gz], U1));
    const read = await admin<{ user_id: string; read_at: Date | null }>(`select user_id, read_at from staff_notifications where country_id = $1`, [gz]);
    expect(read.filter((r) => r.read_at).map((r) => r.user_id)).toEqual([U1]);
    await expect(sql`update staff_notifications set payload = '{"x":1}'::jsonb`.execute(db.asRole('app_api', [gz], U1))).rejects.toThrow(/permission denied/i);
    await expect(sql`insert into staff_notifications (user_id, country_id, kind) values (${U1}::uuid, ${gz}::uuid, 'zakat_changes')`.execute(db.asRole('app_api', [gz], U1))).rejects.toThrow(/permission denied/i);
    await expect(sql`select 1 from staff_notifications`.execute(db.asRole('app_worker'))).rejects.toThrow(/permission denied/i);
  });

  it('the recheck functions are granted to the worker only; settings and prices to the API as well', async () => {
    const w = db.asRole('app_worker');
    const a = db.asRole('app_api', [gz], U1);
    await expect(sql`select * from app.recheck_candidates(null)`.execute(a)).rejects.toThrow(/permission denied/i);
    await expect(sql`select app.queue_zakat_changes_email(${U1}::uuid, '{}'::jsonb, 'k')`.execute(a)).rejects.toThrow(/permission denied/i);
    await expect(sql`select app.write_recheck(null, null, null, '{}', null, null, 'eligible', '{}', false, null, null, null)`.execute(a)).rejects.toThrow(/permission denied/i);
    await sql`select * from app.recheck_candidates(null)`.execute(w);
    for (const role of [w, a]) {
      await sql`select * from app.current_zakat_settings(${gz}::uuid)`.execute(role);
      expect((await sql<{ ok: boolean }>`select ok from app.zakat_prices(${gz}::uuid, 'global', 'gold', null)`.execute(role)).rows[0]!.ok).toBe(false); // no rates yet
    }
  });
});
