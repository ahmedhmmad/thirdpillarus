import 'reflect-metadata';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { startTestDb, type TestDb } from '@bms/test-db';
import { ORG_WIDE, PERMISSIONS, ROLES, VIEW_OF } from '@bms/shared';
import { createDb } from '../../platform/db';
import { PermissionsService } from '../identity/permissions.service';

/**
 * Cross-check of app.staff_has_permission (migration 0044, used by the reporting definer functions) against the API's own
 * decision (PermissionsService.can, which wraps the private `decide`). For every role and every permission, with no
 * override, a grant override and a revoke override, including the grant of a locked permission to a role outside its
 * LOCKED list, the two must agree. The drift test of the two SQL tables is in db/reporting.test.ts.
 */
describe('app.staff_has_permission matches the API permission decision', () => {
  let db: TestDb;
  let apiDb: ReturnType<typeof createDb>;
  let client: pg.Client;
  let eg: string, gz: string, wb: string;
  let n = 0;

  const mkUser = async (roles: [string, string][], overrides: [string, string, 'grant' | 'revoke'][] = []) => {
    const u = (await client.query(`insert into users (email, name_en) values ($1, 'T') returning id`, [`p${++n}@x.org`])).rows[0].id as string;
    for (const [c, r] of roles) await client.query(`insert into user_country_roles (user_id, country_id, role) values ($1,$2,$3)`, [u, c, r]);
    for (const [c, p, e] of overrides) await client.query(`insert into user_permission_overrides (user_id, country_id, permission, effect) values ($1,$2,$3,$4)`, [u, c, p, e]);
    return u;
  };
  const sqlAnswer = async (u: string, c: string, p: string) =>
    (await client.query(`select app.staff_has_permission($1, $2, $3) as ok`, [u, c, p])).rows[0].ok as boolean;

  /** Both answers for every permission in the country; returns the permissions where they differ. */
  const differences = async (u: string, countries: string[]) => {
    const svc = new PermissionsService(apiDb); // one request: one cache
    const bad: string[] = [];
    for (const c of countries) {
      for (const p of PERMISSIONS) {
        const [api, viaSql] = [await svc.can(u, c, p), await sqlAnswer(u, c, p)];
        if (api !== viaSql) bad.push(`${c}:${p} api=${api} sql=${viaSql}`);
      }
    }
    return bad;
  };

  beforeAll(async () => {
    db = await startTestDb();
    await db.migrate();
    client = new pg.Client({ connectionString: db.url });
    await client.connect();
    const c = (await client.query(`select id, code from countries`)).rows;
    eg = c.find((r) => r.code === 'EG').id;
    gz = c.find((r) => r.code === 'GZ').id;
    wb = c.find((r) => r.code === 'WB').id;
    apiDb = createDb({ url: db.url, role: 'app_api', max: 2 });
  });
  afterAll(async () => {
    await client?.end();
    await apiDb?.destroy();
    await db?.stop();
  });

  for (const role of ROLES) {
    it(`${role}: no override, grant override on every permission, revoke override on every permission`, async () => {
      const none = await mkUser([[eg, role]]);
      const grant = await mkUser([[eg, role]], PERMISSIONS.map((p) => [eg, p, 'grant'] as [string, string, 'grant']));
      const revoke = await mkUser([[eg, role]], PERMISSIONS.map((p) => [eg, p, 'revoke'] as [string, string, 'revoke']));
      // the role's own country, and one it does not hold (system_admin is global, the others have nothing there)
      expect(await differences(none, [eg, gz])).toEqual([]);
      expect(await differences(grant, [eg, gz])).toEqual([]);
      expect(await differences(revoke, [eg, gz])).toEqual([]);
    });
  }

  it('edit and view changed one at a time, for every role', async () => {
    for (const role of ROLES) {
      for (const [edit, view] of Object.entries(VIEW_OF)) {
        for (const o of [[[edit, 'grant']], [[edit, 'revoke']], [[view, 'grant']], [[view, 'revoke']], [[edit, 'grant'], [view, 'revoke']], [[edit, 'revoke'], [view, 'grant']]] as [string, 'grant' | 'revoke'][][]) {
          const u = await mkUser([[eg, role]], o.map(([p, e]) => [eg, p, e] as [string, string, 'grant' | 'revoke']));
          expect(await differences(u, [eg]), `${role} ${JSON.stringify(o)}`).toEqual([]);
        }
      }
    }
  });

  it('mixed roles, a global system admin, overrides with no role, and a user with nothing', async () => {
    const mixed = await mkUser([[eg, 'case_worker'], [eg, 'finance'], [gz, 'country_manager']], [[eg, 'export', 'grant'], [eg, 'approve_applications', 'grant'], [gz, 'dashboard', 'revoke']]);
    const globalAdmin = await mkUser([[gz, 'system_admin'], [wb, 'view_only']], [[wb, 'export', 'revoke'], [eg, 'rates', 'grant']]);
    const noRole = await mkUser([], []);
    const overrideOnly = await mkUser([[gz, 'case_worker']], PERMISSIONS.map((p) => [eg, p, 'grant'] as [string, string, 'grant']));
    for (const u of [mixed, globalAdmin, noRole, overrideOnly]) expect(await differences(u, [eg, gz, wb])).toEqual([]);
  });

  it('an organisation-wide permission unticked for a System Admin in one country is unticked in all; for anyone else it stays per country', async () => {
    const admin = await mkUser([[gz, 'system_admin']], [...ORG_WIDE.map((p) => [gz, p, 'revoke'] as [string, string, 'revoke']), [gz, 'audit', 'revoke']]);
    for (const p of ORG_WIDE) expect([await sqlAnswer(admin, gz, p), await sqlAnswer(admin, eg, p)], p).toEqual([false, false]);
    expect([await sqlAnswer(admin, gz, 'audit'), await sqlAnswer(admin, eg, 'audit')]).toEqual([false, true]);
    const sharia = await mkUser([[gz, 'sharia_reviewer'], [eg, 'sharia_reviewer']], [[gz, 'zakat_settings', 'revoke']]);
    expect([await sqlAnswer(sharia, gz, 'zakat_settings'), await sqlAnswer(sharia, eg, 'zakat_settings')]).toEqual([false, true]);
    for (const u of [admin, sharia]) expect(await differences(u, [eg, gz, wb])).toEqual([]);
  });

  it('a locked permission is never granted outside its roles, and is honoured for a role on the list', async () => {
    const cw = await mkUser([[eg, 'case_worker']], [[eg, 'rates', 'grant'], [eg, 'approve_applications', 'grant']]);
    expect(await sqlAnswer(cw, eg, 'rates')).toBe(false);
    expect(await sqlAnswer(cw, eg, 'approve_applications')).toBe(false);
    const cm = await mkUser([[eg, 'country_manager']], [[eg, 'medical', 'grant']]);
    expect(await sqlAnswer(cm, eg, 'medical')).toBe(true); // not locked, granted by override only
    expect(await sqlAnswer(cm, eg, 'rates')).toBe(false);
  });
});
