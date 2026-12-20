import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LOCKED } from '@bms/shared';
import { startHarness } from '../../../test/harness';
import { findUnguardedRoutes, listRoutes } from '../../platform/routes';

describe('users, roles and overrides', () => {
  let h: Awaited<ReturnType<typeof startHarness>>;
  let gz: string, eg: string;
  beforeAll(async () => {
    h = await startHarness();
    gz = h.country('GZ');
    eg = h.country('EG');
  });
  afterAll(() => h?.stop());

  it('every route of the real AppModule is guarded', () => {
    const routes = listRoutes(h.app);
    expect(routes.some((r) => r.controller === 'UsersController')).toBe(true);
    expect(findUnguardedRoutes(routes)).toEqual([]);
  });

  it('country manager cannot create users', async () => {
    const cm = await h.login(await h.newUser([[gz, 'country_manager']]));
    await h.post('/api/users', cm, { email: 'new@example.org', nameEn: 'New' }).expect(403);
    await h.get('/api/users', cm).expect(403);
  });

  it('the staff user list never shows the "Public application" system user', async () => {
    const a = await h.login(await h.newUser([[gz, 'system_admin']]));
    const [sys] = await h.admin<{ id: string }>(`select id from users where is_system`);
    expect(sys).toBeDefined();
    const ids: string[] = [];
    let cursor: string | undefined;
    do {
      const res = await h.get(`/api/users?limit=200${cursor ? `&cursor=${cursor}` : ''}`, a).expect(200);
      ids.push(...res.body.items.map((u: { id: string }) => u.id));
      cursor = res.body.nextCursor ?? undefined;
    } while (cursor);
    expect(ids.length).toBeGreaterThan(0);
    expect(ids).not.toContain(sys!.id);
  });

  it('invite creates the identity, the user row and sends the invite', async () => {
    const a = await h.login(await h.newUser([[gz, 'system_admin']]));
    const res = await h.post('/api/users', a, { email: 'Invitee@Example.org', nameEn: 'Invitee', locale: 'en' }).expect(201);
    expect(res.body.email).toBe('invitee@example.org');
    expect(h.idp.created).toContain('invitee@example.org');
    expect(h.mailer.sent).toContainEqual({ userId: res.body.id, email: 'invitee@example.org', locale: 'en' });
    await h.post('/api/users', a, { email: 'invitee@example.org', nameEn: 'Dup' }).expect(409);
    await h.post('/api/users', a, { email: 'not-an-email', nameEn: 'X' }).expect(422);
  });

  it('re-invite after an orphaned identity reuses the existing sub', async () => {
    const a = await h.login(await h.newUser([[gz, 'system_admin']]));
    h.idp.users.set('orphan@example.org', 'sub-orphan');
    const res = await h.post('/api/users', a, { email: 'orphan@example.org', nameEn: 'Orphan' }).expect(201);
    const [row] = await h.admin<{ cognito_sub: string }>(`select cognito_sub from users where id=$1`, [res.body.id]);
    expect(row!.cognito_sub).toBe('sub-orphan');
    expect(h.idp.deleted).not.toContain('orphan@example.org');
  });

  it('a failed database step deletes the identity created in this call', async () => {
    const a = await h.login(await h.newUser([[gz, 'system_admin']]));
    const orig = h.mailer.sendInvite.bind(h.mailer);
    h.mailer.sendInvite = () => Promise.reject(new Error('outbox down'));
    try {
      await h.post('/api/users', a, { email: 'rollback@example.org', nameEn: 'Rb' }).expect(500);
    } finally {
      h.mailer.sendInvite = orig;
    }
    expect(h.idp.deleted).toContain('rollback@example.org');
    expect(h.idp.users.has('rollback@example.org')).toBe(false);
    await h.post('/api/users', a, { email: 'rollback@example.org', nameEn: 'Rb' }).expect(201);
  });

  it('granting a role writes a business audit entry with reason', async () => {
    const a = await h.login(await h.newUser([[gz, 'system_admin']]));
    const target = await h.newUser([[gz, 'view_only']]);
    await h.post(`/api/users/${target.id}/roles`, a, { countryId: eg, role: 'case_worker', reason: 5 }).expect(422); // optional, but text when given
    await h.post(`/api/users/${target.id}/roles`, a, { countryId: eg, role: 'case_worker', reason: 'covering Cairo' }).expect(201);
    const rows = await h.admin<{ reason: string; context: { userId: string; countryId: string; role: string; action: string } }>(
      `select reason, context from audit_log where kind = 'business' and action = 'role_change' and context->>'userId' = $1`, [target.id]);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.reason).toBe('covering Cairo');
    expect(rows[0]!.context).toMatchObject({ countryId: eg, role: 'case_worker', action: 'grant' });
    // idempotent grant does not duplicate
    await h.post(`/api/users/${target.id}/roles`, a, { countryId: eg, role: 'case_worker', reason: 'again' }).expect(201);
    expect(await h.admin(`select 1 from user_country_roles where user_id=$1 and country_id=$2`, [target.id, eg])).toHaveLength(1);
  });

  it('system-admin: grants only the missing countries, one audit row each, 403 for non-admin, 404 for unknown', async () => {
    const all = await h.admin<{ id: string }>(`select id from countries`);
    const a = await h.login(await h.newUser([[gz, 'system_admin']]));
    const target = await h.newUser([[gz, 'system_admin']]);
    await h.post(`/api/users/${target.id}/system-admin`, a, { reason: 5 }).expect(422); // optional, but text when given
    const res = await h.post(`/api/users/${target.id}/system-admin`, a, { reason: 'runs the whole programme' }).expect(200);
    expect(res.body).toEqual({ ok: true, added: all.length - 1 });
    const audits = await h.admin<{ reason: string; context: { via: string; role: string } }>(
      `select reason, context from audit_log where kind = 'business' and action = 'role_change' and context->>'userId' = $1`, [target.id]);
    expect(audits).toHaveLength(all.length - 1);
    expect(audits[0]!.context).toMatchObject({ via: 'all-countries', role: 'system_admin' });
    const again = await h.post(`/api/users/${target.id}/system-admin`, a, { reason: 'again' }).expect(200);
    expect(again.body).toEqual({ ok: true, added: 0 });
    const cm = await h.login(await h.newUser([[gz, 'country_manager']]));
    await h.post(`/api/users/${target.id}/system-admin`, cm, { reason: 'x y z' }).expect(403);
    const nf = await h.post(`/api/users/00000000-0000-4000-8000-000000000000/system-admin`, a, { reason: 'nobody here' }).expect(404);
    expect(nf.body).toMatchObject({ error: 'user_not_found' });
  });

  it('revoking a role removes it and audits with reason', async () => {
    const a = await h.login(await h.newUser([[gz, 'system_admin']]));
    const target = await h.newUser([[gz, 'view_only'], [gz, 'case_worker']]);
    await h.del(`/api/users/${target.id}/roles/${gz}/case_worker`, a, { reason: 5 }).expect(422);
    await h.del(`/api/users/${target.id}/roles/${gz}/case_worker`, a, { reason: 'left team' }).expect(200);
    const left = await h.admin<{ role: string }>(`select role from user_country_roles where user_id=$1`, [target.id]);
    expect(left.map((r) => r.role)).toEqual(['view_only']);
    const aud = await h.admin<{ reason: string }>(
      `select reason from audit_log where action='role_change' and context->>'userId'=$1 and context->>'action'='revoke'`, [target.id]);
    expect(aud.map((r) => r.reason)).toEqual(['left team']);
    await h.del(`/api/users/${target.id}/roles/${gz}/case_worker`, a, { reason: 'x' }).expect(404);
  });

  it('overrides: needs a reason and a role in that country, audited; locked permissions refused', async () => {
    const a = await h.login(await h.newUser([[gz, 'system_admin']]));
    const target = await h.newUser([[gz, 'view_only']]);
    const body = { countryId: gz, permission: 'medical', effect: 'grant' };
    await h.post(`/api/users/${target.id}/overrides`, a, { ...body, reason: 5 }).expect(422);
    await h.post(`/api/users/${target.id}/overrides`, a, { ...body, reason: 'medical liaison' }).expect(201);
    await h.post(`/api/users/${target.id}/overrides`, a, { ...body, countryId: eg, reason: 'no role there' }).expect(409);
    await h.post(`/api/users/${target.id}/overrides`, a, { ...body, permission: 'users', reason: 'sneaky' }).expect(409);
    const aud = await h.admin<{ reason: string }>(
      `select reason from audit_log where action='role_change' and context->>'userId'=$1 and context->>'permission'='medical'`, [target.id]);
    expect(aud.map((r) => r.reason)).toEqual(['medical liaison']);
    // flipping the effect updates the existing override
    await h.post(`/api/users/${target.id}/overrides`, a, { ...body, effect: 'revoke', reason: 'withdrawn' }).expect(201);
    const o = await h.admin<{ effect: string }>(`select effect from user_permission_overrides where user_id=$1`, [target.id]);
    expect(o.map((r) => r.effect)).toEqual(['revoke']);
  });

  it('every LOCKED permission refuses a grant override for a role outside its allowed roles', async () => {
    const a = await h.login(await h.newUser([[gz, 'system_admin']]));
    const target = await h.newUser([[gz, 'view_only']]);
    for (const permission of Object.keys(LOCKED)) {
      await h.post(`/api/users/${target.id}/overrides`, a, { countryId: gz, permission, effect: 'grant', reason: `try ${permission}` }).expect(409);
    }
    const o = await h.admin(`select 1 from user_permission_overrides where user_id=$1`, [target.id]);
    expect(o).toHaveLength(0);
  });

  it('deactivate ends sessions and blocks the user', async () => {
    const a = await h.login(await h.newUser([[gz, 'system_admin']]));
    const target = await h.newUser([[gz, 'case_worker']]);
    const t = await h.login(target);
    await h.get('/api/countries', t).expect(200);
    await h.post(`/api/users/${target.id}/deactivate`, a, { reason: 5 }).expect(422);
    await h.post(`/api/users/${target.id}/deactivate`, a, { reason: 'left org' }).expect(201);
    await h.get('/api/countries', t).expect(401);
  });

  it('limit=500 is clamped to 200; cursor pages without gaps', async () => {
    const a = await h.login(await h.newUser([[gz, 'system_admin']]));
    for (let i = 0; i < 205; i++) {
      await h.admin(`insert into users (email, name_en) values ($1, 'Bulk')`, [`bulk${i}@example.org`]);
    }
    const big = await h.get('/api/users?limit=500', a).expect(200);
    expect(big.body.items).toHaveLength(200);
    expect(big.body.nextCursor).toBeTruthy();
    const dflt = await h.get('/api/users', a).expect(200);
    expect(dflt.body.items).toHaveLength(50);
    const seen = new Set<string>();
    let cursor: string | null = null;
    do {
      const r: { body: { items: { id: string }[]; nextCursor: string | null } } =
        await h.get(`/api/users?limit=200${cursor ? `&cursor=${cursor}` : ''}`, a).expect(200);
      for (const u of r.body.items) {
        expect(seen.has(u.id)).toBe(false);
        seen.add(u.id);
      }
      cursor = r.body.nextCursor;
    } while (cursor);
    const [{ n }] = await h.admin<{ n: string }>(`select count(*)::text n from users where not is_system`) as [{ n: string }];
    expect(seen.size).toBe(Number(n));
    await h.get('/api/users?cursor=%25%25bad', a).expect(422);
  });
});
