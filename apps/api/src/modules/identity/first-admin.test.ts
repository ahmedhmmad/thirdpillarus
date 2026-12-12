import 'reflect-metadata';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { startTestDb, type TestDb } from '@bms/test-db';
import { TemporaryPasswordSchema } from '@bms/shared';
import { createDb } from '../../platform/db';
import { FakeIdentityProvider } from '../../../test/fake-identity-provider';
import { createFirstAdmin, FirstAdminRefused } from './first-admin';

const apiDir = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

describe('createFirstAdmin (the one-time first System Admin script)', () => {
  let db: TestDb;
  let apiDb: ReturnType<typeof createDb>;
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
    // The script connects like the API: as app_api, with every country in scope and no acting user.
    apiDb = createDb({ url: db.url, role: 'app_api', max: 2 });
  });
  afterAll(async () => {
    await apiDb?.destroy();
    await db?.stop();
  });

  it('rolls the identity back when the database step fails', async () => {
    const idp = new FakeIdentityProvider();
    await admin(`create or replace function public.fa_fail() returns trigger language plpgsql as $$
      begin raise exception 'simulated database failure'; end $$`);
    await admin(`create trigger fa_fail before insert on user_country_roles for each row execute function public.fa_fail()`);
    try {
      await expect(createFirstAdmin(apiDb, idp, { email: 'first@example.org', nameEn: 'First Admin' })).rejects.toThrow(/simulated database failure/);
    } finally {
      await admin(`drop trigger fa_fail on user_country_roles`);
    }
    expect(idp.created).toEqual(['first@example.org']);
    expect(idp.deleted).toEqual(['first@example.org']);
    expect(idp.users.size).toBe(0);
    expect(await admin(`select 1 from users where email = 'first@example.org'`)).toHaveLength(0);
  });

  it('two concurrent runs for one email: one creates the admin, the other refuses, and the identity survives', async () => {
    const idp = new FakeIdentityProvider();
    idp.delayMs = 300;
    const runs = await Promise.allSettled([
      createFirstAdmin(apiDb, idp, { email: 'race@example.org', nameEn: 'Racer A' }),
      createFirstAdmin(apiDb, idp, { email: 'race@example.org', nameEn: 'Racer B' }),
    ]);
    expect(runs.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const lost = runs.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    expect(lost.reason).toBeInstanceOf(FirstAdminRefused);
    const [row] = await admin<{ cognito_sub: string }>(`select cognito_sub from users where email = 'race@example.org'`);
    expect(idp.users.get('race@example.org')).toBe(row!.cognito_sub);
    expect(idp.deleted).toEqual([]);
    // reset for the following tests, which start from an environment with no admin
    await admin(`delete from user_country_roles`);
    await admin(`delete from users where email = 'race@example.org'`);
  });

  it('creates the identity with a temporary password, the user bound to its sub, and system_admin, audited with no actor', async () => {
    const idp = new FakeIdentityProvider();
    const out = await createFirstAdmin(apiDb, idp, { email: 'First@Example.org', nameEn: 'First Admin', nameAr: 'المدير الأول', locale: 'en' });
    expect(TemporaryPasswordSchema.safeParse(out.temporaryPassword).success).toBe(true);
    expect(idp.tempPasswords.get('first@example.org')).toBe(out.temporaryPassword);

    const [u] = await admin<{ id: string; email: string; name_en: string; name_ar: string; locale: string; cognito_sub: string; created_by: string | null }>(
      `select id, email::text, name_en, name_ar, locale, cognito_sub, created_by from users where email = 'first@example.org'`);
    expect(u).toMatchObject({ id: out.userId, name_en: 'First Admin', name_ar: 'المدير الأول', locale: 'en', cognito_sub: idp.users.get('first@example.org'), created_by: null });

    // system_admin is global: one grant in every country, as the session gives an admin every country.
    const countries = await admin<{ id: string }>(`select id from countries`);
    const roles = await admin<{ country_id: string; role: string }>(`select country_id, role from user_country_roles where user_id = $1`, [out.userId]);
    expect(roles.every((r) => r.role === 'system_admin')).toBe(true);
    expect(roles.map((r) => r.country_id).sort()).toEqual(countries.map((c) => c.id).sort());

    const audit = await admin<{ user_id: string | null; reason: string; context: { action: string; userId: string; role: string } }>(
      `select user_id, reason, context from audit_log where kind = 'business' and context->>'userId' = $1`, [out.userId]);
    expect(audit).toHaveLength(countries.length);
    expect(audit.every((a) => a.user_id === null && a.context.action === 'grant' && a.context.role === 'system_admin')).toBe(true);

    // The password is nowhere in the database.
    for (const table of ['audit_log', 'users', 'user_country_roles', 'idempotency_keys', 'outbox_messages']) {
      expect(await admin(`select 1 from ${table} t where t::text like $1`, [`%${out.temporaryPassword}%`]), table).toHaveLength(0);
    }
  });

  it('refuses a second time, before touching the identity provider', async () => {
    const idp = new FakeIdentityProvider();
    const e = await createFirstAdmin(apiDb, idp, { email: 'second@example.org', nameEn: 'Second' }).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(FirstAdminRefused);
    expect((e as Error).message).toMatch(/active System Admin already exists/);
    expect(idp.created).toEqual([]);
    expect(await admin(`select 1 from users where email = 'second@example.org'`)).toHaveLength(0);
  });

  it('the command line refuses with exit 2 and a clear message, and checks its arguments', () => {
    const run = (args: string[], env: Record<string, string> = {}) => spawnSync(process.execPath, ['--import', 'tsx', 'scripts/create-first-admin.ts', ...args], {
      cwd: apiDir, encoding: 'utf8',
      // Any accidental AWS call would go nowhere: the refusal happens before Cognito is contacted.
      env: { ...process.env, AWS_ENDPOINT_URL: 'http://127.0.0.1:9', AWS_ACCESS_KEY_ID: 'x', AWS_SECRET_ACCESS_KEY: 'x', ...env },
    });
    const usage = run([]);
    expect(usage.status).toBe(64);
    expect(usage.stderr).toMatch(/--email and --name-en are required/);
    const env = { DATABASE_URL: db.url, DB_ROLE: 'app_api', COGNITO_USER_POOL_ID: 'eu-west-1_TESTPOOL1', AWS_REGION: 'eu-west-1' };
    const refused = run(['--email', 'third@example.org', '--name-en', 'Third'], env);
    expect(refused.status).toBe(2);
    expect(refused.stderr).toMatch(/refused: an active System Admin already exists/);
    expect(refused.stdout).toBe('');
  });

  it('runs again once no active System Admin is left (all deactivated)', async () => {
    await admin(`update users set deactivated_at = now() where email = 'first@example.org'`);
    const idp = new FakeIdentityProvider();
    const out = await createFirstAdmin(apiDb, idp, { email: 'recovery@example.org', nameEn: 'Recovery' });
    expect(out.userId).toBeTruthy();
  });

  it('rejects an invalid email before doing anything', async () => {
    const idp = new FakeIdentityProvider();
    await expect(createFirstAdmin(apiDb, idp, { email: 'not-an-email', nameEn: 'X' })).rejects.toThrow();
    expect(idp.created).toEqual([]);
  });
});
