import { cpSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { bootstrapMasterRoles, startTestDb, type TestDb } from '@bms/test-db';
import { migrate } from './migrate';

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const run = async (url: string, text: string, params: unknown[] = []): Promise<Row[]> => {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try { return (await c.query(text, params)).rows; } finally { await c.end(); }
};

/** 0097 on a database that already has per-person changes, as staging does: nobody gains or loses a permission by the new rules alone. */
describe('per-person permissions (0097)', () => {
  let db: TestDb;
  let gz: string;
  let eg: string;
  const ids: Record<string, string> = {};
  const a = (text: string, params: unknown[] = []) => run(db.url, text, params);
  const can = async (who: string, p: string, at = gz) => (await a(`select app.staff_has_permission($1, $2, $3) as ok`, [ids[who], at, p]))[0]!.ok as boolean;

  beforeAll(async () => {
    db = await startTestDb();
    await bootstrapMasterRoles(db.url);
    const dir = mkdtempSync(join(tmpdir(), 'mig-'));
    try {
      for (const f of readdirSync(join(__dirname, 'migrations')).filter((x) => x.endsWith('.sql') && x < '0097')) cpSync(join(__dirname, 'migrations', f), join(dir, f));
      await migrate(db.url, dir);
    } finally { rmSync(dir, { recursive: true, force: true }); }
    gz = (await a(`select id from countries where code = 'GZ'`))[0]!.id;
    eg = (await a(`select id from countries where code = 'EG'`))[0]!.id;
    const person = async (name: string, role: string, permission: string, effect: string) => {
      ids[name] = (await a(`insert into users (email, name_en) values ($1, $2) returning id`, [`${name}@example.org`, name]))[0]!.id;
      await a(`insert into user_country_roles (user_id, country_id, role) values ($1, $2, $3)`, [ids[name], gz, role]);
      await a(`insert into user_permission_overrides (user_id, country_id, permission, effect) values ($1, $2, $3, $4)`, [ids[name], gz, permission, effect]);
    };
    await person('formerAdmin', 'case_worker', 'programs', 'grant'); // given while a System Admin, asleep since
    await person('admin', 'system_admin', 'programs', 'grant');
    await person('worker', 'case_worker', 'distributions_view', 'revoke'); // did nothing: the role holds distributions
    await person('viewer', 'system_admin', 'distributions_view', 'revoke'); // did take it away
    await person('programAdmin', 'system_admin', 'programs_view', 'revoke'); // did nothing: the role holds programs
    await person('oneCountry', 'system_admin', 'users', 'revoke'); // did nothing: Users & roles still opened through the other countries
    await person('zakat', 'system_admin', 'zakat_settings', 'revoke'); // did work: a country's own settings ask for it there
    await person('consent', 'system_admin', 'consent_migration', 'revoke'); // the same
    await person('nowhere', 'system_admin', 'users', 'revoke');
    await a(`insert into user_permission_overrides (user_id, country_id, permission, effect) select $1, id, 'users', 'revoke' from countries where id <> $2`, [ids.nowhere, gz]);
    await person('medic', 'case_worker', 'medical', 'grant');
    await migrate(db.url);
  });
  afterAll(() => db?.stop());

  it('a sleeping programs grant does not wake up', async () => {
    expect(await can('formerAdmin', 'programs')).toBe(false);
    expect(await can('admin', 'programs')).toBe(true);
  });
  it('taking View distributions away, which did nothing next to Edit, does not take Edit away now', async () => {
    expect([await can('worker', 'distributions'), await can('worker', 'distributions_view')]).toEqual([true, true]);
    expect(await can('viewer', 'distributions_view')).toBe(false);
  });
  it('the same for View programs next to Edit programs', async () => {
    expect([await can('programAdmin', 'programs'), await can('programAdmin', 'programs_view')]).toEqual([true, true]);
  });
  it('Users & roles unticked in one country only, which stopped nothing, does not lock a System Admin out now; unticked everywhere stays so', async () => {
    expect([await can('oneCountry', 'users'), await can('oneCountry', 'users', eg)]).toEqual([true, true]);
    expect([await can('nowhere', 'users'), await can('nowhere', 'users', eg)]).toEqual([false, false]);
  });
  it('zakat settings and the consent migration, which were closed in that country, are not handed back: now closed everywhere', async () => {
    for (const c of [gz, eg]) expect([await can('zakat', 'zakat_settings', c), await can('consent', 'consent_migration', c)]).toEqual([false, false]);
  });
  it('other changes stay, and the one-time policy is gone', async () => {
    expect(await can('medic', 'medical')).toBe(true);
    expect(await a(`select permission, effect from user_permission_overrides where user_id <> $1 order by permission, effect`, [ids.nowhere])).toEqual([
      { permission: 'consent_migration', effect: 'revoke' }, { permission: 'distributions_view', effect: 'revoke' }, { permission: 'medical', effect: 'grant' },
      { permission: 'programs', effect: 'grant' }, { permission: 'zakat_settings', effect: 'revoke' },
    ]);
    expect(await a(`select 1 from pg_policies where policyname = 'tmp_0097'`)).toEqual([]);
  });
});
