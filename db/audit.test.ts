import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { sql } from 'kysely';
import { startTestDb, type TestDb } from '@bms/test-db';

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const USER = '11111111-1111-1111-1111-111111111111';

async function admin<T extends pg.QueryResultRow>(url: string, text: string, params: unknown[] = []): Promise<T[]> {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try {
    return (await c.query<T>(text, params)).rows;
  } finally {
    await c.end();
  }
}

describe('audit log', () => {
  let db: TestDb;
  beforeAll(async () => {
    db = await startTestDb();
    await db.migrate();
  });
  afterAll(async () => {
    await db.stop();
  });

  it('update on users writes before/after and user_id/request_id', async () => {
    const api = db.asRole('app_api');
    const id = '22222222-2222-2222-2222-222222222222';
    // only a System Admin may add a user directly (0110)
    await admin(db.url, `insert into users (id, email, name_en) values ($1, 'actor@x.org', 'Actor')`, [USER]);
    await admin(db.url, `insert into user_country_roles (user_id, country_id, role) select $1, id, 'system_admin' from countries where code = 'GZ'`, [USER]);
    await api.transaction().execute(async (trx) => {
      await sql`select set_config('app.user_id', ${USER}, true), set_config('app.request_id', 'req-1', true)`.execute(trx);
      await sql`insert into users (id, email, name_en) values (${id}, 'a@x.org', 'Old')`.execute(trx);
      await sql`update users set name_en = 'New' where id = ${id}`.execute(trx);
    });
    const rows = await admin<Row>(db.url, `select * from audit_log where row_id = $1 order by id`, [id]);
    expect(rows.map((r) => r.action)).toEqual(['INSERT', 'UPDATE']);
    const upd = rows[1]!;
    expect(upd.table_name).toBe('users');
    expect(upd.kind).toBe('row');
    expect(upd.before.name_en).toBe('Old');
    expect(upd.after.name_en).toBe('New');
    expect(upd.changed_fields).toEqual(['name_en']);
    expect(upd.user_id).toBe(USER);
    expect(upd.request_id).toBe('req-1');
  });

  it('missing app.user_id / app.request_id yield NULL, not an error', async () => {
    const api = db.asRole('app_api'); // asRole sets empty-string user_id
    const id = '33333333-3333-3333-3333-333333333333';
    await sql`insert into users (id, email, name_en) values (${id}, 'b@x.org', 'B')`.execute(api);
    const rows = await admin<Row>(db.url, `select user_id, request_id from audit_log where row_id = $1`, [id]);
    expect(rows[0]!).toEqual({ user_id: null, request_id: null });
  });

  it('sensitive column change records only the field name', async () => {
    await admin(db.url, `create table audit_probe (id uuid primary key default gen_random_uuid(), name_ar text, note text)`);
    await admin(db.url, `alter table audit_probe owner to app_owner`);
    await admin(db.url, `set role app_owner; select app.attach_audit('audit_probe', '{name_ar}')`);
    const id = (await admin<{ id: string }>(db.url, `insert into audit_probe (name_ar, note) values ('SECRET-VALUE', 'n1') returning id`))[0]!.id;
    await admin(db.url, `update audit_probe set name_ar = 'OTHER-SECRET', note = 'n2' where id = $1`, [id]);
    const rows = await admin<Row>(db.url, `select * from audit_log where table_name = 'audit_probe' order by id`);
    expect(rows).toHaveLength(2);
    const upd = rows[1]!;
    expect(upd.changed_fields).toContain('name_ar');
    expect(upd.changed_fields).toContain('note');
    expect(upd.before).not.toHaveProperty('name_ar');
    expect(upd.after).not.toHaveProperty('name_ar');
    expect(upd.after.note).toBe('n2');
    expect(JSON.stringify(rows)).not.toMatch(/SECRET/);
  });

  it('attach_audit rejects an unknown sensitive column name', async () => {
    await expect(
      admin(db.url, `set role app_owner; select app.attach_audit('programs', '{name_arr}')`),
    ).rejects.toThrow(/column name_arr does not exist/);
  });

  it('audit_business records a business entry', async () => {
    const api = db.asRole('app_api');
    await api.transaction().execute(async (trx) => {
      await sql`select set_config('app.user_id', ${USER}, true)`.execute(trx);
      await sql`select app.audit_business('beneficiary.erased', 'GDPR request', '{"ticket": 7}'::jsonb)`.execute(trx);
    });
    const rows = await admin<Row>(db.url, `select * from audit_log where kind = 'business'`);
    expect(rows).toHaveLength(1);
    expect(rows[0]!).toMatchObject({ action: 'beneficiary.erased', reason: 'GDPR request', user_id: USER, table_name: null });
    expect(rows[0]!.context).toEqual({ ticket: 7 });
  });

  it('app_api cannot insert, update, delete or truncate audit_log directly', async () => {
    const api = db.asRole('app_api');
    await expect(sql`update audit_log set reason = 'x'`.execute(api)).rejects.toThrow(/permission denied/i);
    await expect(sql`delete from audit_log`.execute(api)).rejects.toThrow(/permission denied/i);
    await expect(sql`truncate audit_log`.execute(api)).rejects.toThrow(/permission denied/i);
    await expect(sql`insert into audit_log (action, kind) values ('x', 'row')`.execute(api)).rejects.toThrow(/permission denied/i);
  });

  it('even the owner cannot update or delete audit rows', async () => {
    await expect(admin(db.url, `set role app_owner; update audit_log set reason = 'x'`)).rejects.toThrow(/add-only/);
    await expect(admin(db.url, `set role app_owner; delete from audit_log`)).rejects.toThrow(/add-only/);
    await expect(admin(db.url, `set role app_owner; truncate audit_log`)).rejects.toThrow(/add-only/);
  });
});
