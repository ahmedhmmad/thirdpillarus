import 'reflect-metadata';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { startTestDb, type TestDb } from '@bms/test-db';
import { LOCKED, PERMISSIONS, ROLE_PERMISSIONS } from '@bms/shared';
import { createDb } from '../../platform/db';
import { PermissionsService } from './permissions.service';

describe('PermissionsService', () => {
  let db: TestDb;
  let apiDb: ReturnType<typeof createDb>;
  let eg: string, gz: string;
  let n = 0;

  const admin = async (text: string, params: unknown[] = []) => {
    const c = new pg.Client({ connectionString: db.url });
    await c.connect();
    try {
      return (await c.query(text, params)).rows;
    } finally {
      await c.end();
    }
  };
  const mkUser = async (roles: [string, string][], overrides: [string, string, 'grant' | 'revoke'][] = []) => {
    const [u] = await admin(`insert into users (email, name_en) values ($1, 'T') returning id`, [`u${++n}@x.org`]);
    for (const [c, r] of roles) await admin(`insert into user_country_roles (user_id, country_id, role) values ($1,$2,$3)`, [u.id, c, r]);
    for (const [c, p, e] of overrides)
      await admin(`insert into user_permission_overrides (user_id, country_id, permission, effect) values ($1,$2,$3,$4)`, [u.id, c, p, e]);
    return u.id as string;
  };
  const svc = () => new PermissionsService(apiDb);

  beforeAll(async () => {
    db = await startTestDb();
    await db.migrate();
    const c = await admin(`select id, code from countries where code in ('GZ','EG')`);
    eg = c.find((r) => r.code === 'EG').id;
    gz = c.find((r) => r.code === 'GZ').id;
    apiDb = createDb({ url: db.url, role: 'app_api', max: 2 });
  });
  afterAll(async () => {
    await apiDb.destroy();
    await db.stop();
  });

  it('case worker in GZ can intake in GZ, not in EG', async () => {
    const u = await mkUser([[gz, 'case_worker']]);
    const s = svc();
    expect(await s.can(u, gz, 'intake')).toBe(true);
    expect(await s.can(u, eg, 'intake')).toBe(false);
    expect(await s.countriesWith(u, 'intake')).toEqual([gz]);
  });

  it('override grant of rates to a case worker has no effect', async () => {
    const u = await mkUser([[gz, 'case_worker']], [[gz, 'rates', 'grant'], [gz, 'ledger_payout_revoke', 'grant']]);
    const s = svc();
    expect(await s.can(u, gz, 'rates')).toBe(false);
    expect(await s.can(u, gz, 'ledger_payout_revoke')).toBe(false);
    expect(await s.countriesWith(u, 'rates')).toEqual([]);
  });

  it('override revoke removes a role permission', async () => {
    const u = await mkUser([[gz, 'case_worker']], [[gz, 'intake', 'revoke']]);
    expect(await svc().can(u, gz, 'intake')).toBe(false);
    expect(await svc().can(u, gz, 'records')).toBe(true);
  });

  it('override revoke removes a locked permission from a role that holds it', async () => {
    const u = await mkUser([[gz, 'finance']], [[gz, 'rates', 'revoke']]);
    expect(await svc().can(u, gz, 'rates')).toBe(false);
  });

  it('system_admin does not hold rates', async () => {
    const u = await mkUser([[gz, 'system_admin']], [[gz, 'rates', 'grant']]);
    expect(await svc().can(u, gz, 'rates')).toBe(false);
    expect(await svc().can(u, gz, 'users')).toBe(true);
  });

  it('system_admin in any country is admin in all countries', async () => {
    const u = await mkUser([[gz, 'system_admin']]);
    const s = svc();
    expect(await s.can(u, eg, 'country_settings')).toBe(true);
    expect((await s.countriesWith(u, 'country_settings')).sort()).toEqual(
      (await admin('select id from countries')).map((r) => r.id).sort(),
    );
  });

  it('medical only via override', async () => {
    for (const perms of Object.values(ROLE_PERMISSIONS)) expect(perms).not.toContain('medical');
    const plain = await mkUser([[gz, 'case_worker']]);
    const granted = await mkUser([[gz, 'case_worker']], [[gz, 'medical', 'grant']]);
    expect(await svc().can(plain, gz, 'medical')).toBe(false);
    expect(await svc().can(granted, gz, 'medical')).toBe(true);
    expect(await svc().can(granted, eg, 'medical')).toBe(false);
  });

  it('override grant without a role in that country has no effect', async () => {
    const u = await mkUser([[gz, 'case_worker']], [[eg, 'medical', 'grant']]);
    expect(await svc().can(u, eg, 'medical')).toBe(false);
    expect(await svc().countriesWith(u, 'medical')).toEqual([]);
  });

  it('unknown override permission names grant nothing', async () => {
    const u = await mkUser([[gz, 'case_worker']], [[gz, 'bogus_perm', 'grant']]);
    expect(await svc().can(u, gz, 'bogus_perm' as never)).toBe(false);
    expect(await svc().can(u, gz, 'intake')).toBe(true);
  });

  it('finance holds only dashboard, rates and the ledger permissions', () => {
    expect([...ROLE_PERMISSIONS.finance].sort()).toEqual(['dashboard', 'ledger_payout_revoke', 'ledger_record_spend', 'rates']);
  });

  it('sharia_reviewer holds only zakat_settings plus the zakat read permissions', async () => {
    expect([...ROLE_PERMISSIONS.sharia_reviewer].sort()).toEqual(['zakat_review', 'zakat_settings']);
    const u = await mkUser([[gz, 'sharia_reviewer']]);
    const s = svc();
    for (const p of PERMISSIONS) expect(await s.can(u, gz, p)).toBe(ROLE_PERMISSIONS.sharia_reviewer.includes(p));
  });

  it('no role holds a locked permission outside LOCKED', () => {
    for (const [role, perms] of Object.entries(ROLE_PERMISSIONS))
      for (const p of perms) {
        const allowed = LOCKED[p];
        if (allowed) expect(allowed, `${role} ${p}`).toContain(role);
      }
  });

  it('caches per instance (one lookup per request)', async () => {
    const u = await mkUser([[gz, 'view_only']]);
    const s = svc();
    expect(await s.can(u, gz, 'dashboard')).toBe(true);
    await admin(`delete from user_country_roles where user_id = $1`, [u]);
    expect(await s.can(u, gz, 'dashboard')).toBe(true); // cached
    expect(await svc().can(u, gz, 'dashboard')).toBe(false); // fresh request
  });
});
