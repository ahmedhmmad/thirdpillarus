import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cpSync, mkdtempSync, appendFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { sql } from 'kysely';
import { startTestDb, type TestDb } from '@bms/test-db';
import { migrate } from './migrate';

const here = dirname(fileURLToPath(import.meta.url));

async function query<T extends pg.QueryResultRow>(url: string, text: string): Promise<T[]> {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try {
    return (await c.query<T>(text)).rows;
  } finally {
    await c.end();
  }
}

describe('migrations', () => {
  let db: TestDb;
  beforeAll(async () => {
    db = await startTestDb();
  });
  afterAll(async () => {
    await db.stop();
  });

  it('migrate is idempotent: second run applies 0 new files', async () => {
    await migrate(db.url);
    const before = await query<{ n: string }>(db.url, 'select count(*) n from schema_migrations');
    expect(Number(before[0]?.n)).toBeGreaterThanOrEqual(3);
    await migrate(db.url);
    const after = await query<{ n: string }>(db.url, 'select count(*) n from schema_migrations');
    expect(after[0]?.n).toBe(before[0]?.n);
  });

  it('edited applied migration is refused', async () => {
    await migrate(db.url);
    const dir = mkdtempSync(join(tmpdir(), 'mig-'));
    try {
      cpSync(join(here, 'migrations'), dir, { recursive: true });
      appendFileSync(join(dir, '0002_reference.sql'), '\n-- tampered\n');
      await expect(migrate(db.url, dir)).rejects.toThrow(/0002_reference\.sql.*changed/i);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('app_api cannot DROP or ALTER tables', async () => {
    await migrate(db.url);
    const api = db.asRole('app_api');
    try {
      await expect(sql`drop table users`.execute(api)).rejects.toThrow(/must be owner/);
      await expect(sql`alter table users add column x int`.execute(api)).rejects.toThrow(/must be owner/);
      await expect(sql`create table t_evil (a int)`.execute(api)).rejects.toThrow(/permission denied/);
    } finally {
      await api.destroy();
    }
  });

  it('JOD has 3 minor digits and countries are seeded', async () => {
    await migrate(db.url);
    const api = db.asRole('app_api');
    try {
      const r = await sql<{ minor_digits: number }>`select minor_digits from currencies where code = 'JOD'`.execute(api);
      expect(r.rows[0]?.minor_digits).toBe(3);
      const c = await sql<{ code: string }>`select code from countries order by code`.execute(api);
      expect(c.rows.map((x) => x.code)).toEqual(['EG', 'GZ', 'WB']);
    } finally {
      await api.destroy();
    }
  });

  it('tables are owned by app_owner and no role has BYPASSRLS', async () => {
    await migrate(db.url);
    const owners = await query<{ tableowner: string }>(
      db.url,
      `select distinct tableowner from pg_tables where schemaname = 'public' and tablename <> 'schema_migrations'`,
    );
    expect(owners).toEqual([{ tableowner: 'app_owner' }]);
    const bypass = await query(db.url, `select rolname from pg_roles where rolname like 'app\\_%' and rolbypassrls`);
    expect(bypass).toEqual([]);
  });

  it('user_permission_overrides.effect only accepts grant|revoke', async () => {
    await migrate(db.url);
    await expect(
      query(
        db.url,
        `insert into user_permission_overrides (user_id, country_id, permission, effect)
         select u.id, c.id, 'x', 'allow' from
           (insert into users (email, cognito_sub, name_en) values ('a@b.c','sub1','A') returning id) u,
           (select id from countries limit 1) c`,
      ),
    ).rejects.toThrow();
  });
});
