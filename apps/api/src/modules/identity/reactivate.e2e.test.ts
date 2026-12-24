import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startHarness, type Session } from '../../../test/harness';

type User = { id: string; email: string; sub: string };

/** POST /api/users/:id/reactivate: a System Admin opens a deactivated account again, with the access it still has. */
describe('reactivate a deactivated account', () => {
  let h: Awaited<ReturnType<typeof startHarness>>;
  let gz: string, eg: string;
  let adminUser: User, admin: Session;
  beforeAll(async () => {
    h = await startHarness();
    gz = h.country('GZ');
    eg = h.country('EG');
    adminUser = await h.newUser([[gz, 'system_admin']]);
    await h.newUser([[gz, 'system_admin']]);
    admin = await h.login(adminUser);
  });
  afterAll(() => h?.stop());

  const deactivate = (u: { id: string }) => h.post(`/api/users/${u.id}/deactivate`, admin, { reason: 'left' });
  /** What the Users screen shows, and so what the admin confirms. */
  const accessOf = async (id: string) => {
    const res = await h.get('/api/users?limit=200', admin).expect(200);
    return res.body.items.find((u: { id: string }) => u.id === id).access as object[];
  };
  const reactivate = async (u: { id: string }, extra: object = {}, s: Session = admin) =>
    h.post(`/api/users/${u.id}/reactivate`, s, { opened: await accessOf(u.id), ...extra });
  const closedAt = async (u: { id: string }) => (await h.admin<{ deactivated_at: Date | null }>(`select deactivated_at from users where id = $1`, [u.id]))[0]!.deactivated_at;
  const entries = (u: { id: string }, action: string) =>
    h.admin<{ reason: string | null; user_id: string }>(`select reason, user_id from audit_log where kind = 'business' and action = $1 and context->>'userId' = $2`, [action, u.id]);
  const signIn = async (u: User) => (await h.withOrigin(h.http().post('/api/auth/exchange')).send({ idToken: await h.sign({ sub: u.sub, email: u.email, email_verified: true }) })).status;

  const phone = async (u: User) => {
    const device = randomUUID();
    const open = async () => {
      const token = await h.loginField(u, device);
      const set = (r: ReturnType<typeof h.withOrigin>) => r.set('Authorization', `Bearer ${token}`).set('X-Device-Id', device).set('X-App-Version', '1.0.0');
      return { get: (p: string) => set(h.withOrigin(h.http().get(p))), post: (p: string, b: object = {}) => set(h.withOrigin(h.http().post(p))).send(b) };
    };
    const api = await open();
    expect((await api.post('/api/field/devices', { deviceId: device, platform: 'android', model: 'Pixel', osVersion: '14', appVersion: '1.0.0' })).status).toBe(201);
    return { device, api, open };
  };

  it('gives the person back their role and their own changes, after a new sign-in', async () => {
    const u = await h.newUser([[gz, 'case_worker']]);
    await h.post(`/api/users/${u.id}/overrides`, admin, { countryId: gz, permission: 'distributions', effect: 'revoke' }).expect(201);
    await deactivate(u).expect(201);
    expect(await signIn(u)).toBe(403);
    expect((await reactivate(u)).status).toBe(200);
    expect(await closedAt(u)).toBeNull();
    const me = await h.get('/api/me', await h.login(u)).expect(200);
    expect(me.body.countries).toMatchObject([{ countryId: gz, roles: ['case_worker'] }]);
    expect(me.body.countries[0].permissions).toContain('intake');
    expect(me.body.countries[0].permissions).not.toContain('distributions');
  });

  it('sessions that ended stay ended, and one left open by a crossing sign-in is ended too', async () => {
    const u = await h.newUser([[gz, 'case_worker']]);
    const web = await h.login(u);
    const p = await phone(u);
    await deactivate(u).expect(201);
    const ended = () => h.admin(`select id, ended_at from sessions where user_id = $1 and token_hash <> 'crossed' order by id`, [u.id]);
    const before = await ended();
    await h.admin(`insert into sessions (token_hash, user_id) values ('crossed', $1)`, [u.id]);
    expect((await reactivate(u)).status).toBe(200);
    await h.get('/api/me', web).expect(401);
    expect((await p.api.get('/api/me')).status).toBe(401);
    expect(await ended()).toEqual(before);
    expect((await h.admin<{ over: boolean }>(`select ended_at is not null as over from sessions where token_hash = 'crossed'`))[0]!.over).toBe(true);
  });

  it('a revoked or wipe-ordered phone stays blocked; one with no order works after a new sign-in', async () => {
    const u = await h.newUser([[gz, 'case_worker']]);
    const [revoked, wiped, plain] = [await phone(u), await phone(u), await phone(u)];
    await h.post(`/api/devices/${revoked.device}/revoke`, admin, { reason: 'lost' }).expect(200);
    await h.post(`/api/devices/${wiped.device}/wipe`, admin, { reason: 'stolen' }).expect(200);
    await deactivate(u).expect(201);
    const orders = () => h.admin(`select id, revoked_at, wipe_requested_at from devices where user_id = $1 order by id`, [u.id]);
    const before = await orders();
    expect((await reactivate(u)).status).toBe(200);
    expect(await orders()).toEqual(before);
    expect(await (await revoked.open()).get('/api/field/config')).toMatchObject({ status: 403, body: { error: 'device_revoked' } });
    expect((await (await wiped.open()).get('/api/field/config')).status).toBe(410);
    expect((await (await plain.open()).get('/api/me')).status).toBe(200);
  });

  it('only a System Admin can do it, and the refusal names them', async () => {
    const u = await h.newUser([[gz, 'case_worker']]);
    await deactivate(u).expect(201);
    for (const role of ['country_manager', 'finance', 'case_worker']) {
      const res = await reactivate(u, {}, await h.login(await h.newUser([[gz, role]])));
      expect(res.status, role).toBe(403);
      expect(res.body).toMatchObject({ error: 'permission_denied', params: { needsRole: 'system_admin' } });
    }
    expect(await closedAt(u)).not.toBeNull();
  });

  it('refuses your own account, an unknown one and the system user', async () => {
    const own = await reactivate(adminUser);
    expect([own.status, own.body.error]).toEqual([403, 'own_permissions']);
    const [sys] = await h.admin<{ id: string }>(`select id from users where is_system`);
    for (const id of [randomUUID(), sys!.id]) {
      const res = await h.post(`/api/users/${id}/reactivate`, admin, { opened: [] });
      expect([res.status, res.body.error]).toEqual([404, 'user_not_found']);
    }
  });

  it('refuses when the access is no longer what the admin was shown', async () => {
    const u = await h.newUser([[gz, 'view_only']]);
    await deactivate(u).expect(201);
    const opened = await accessOf(u.id);
    await h.post(`/api/users/${u.id}/roles`, admin, { countryId: gz, role: 'case_worker' }).expect(201);
    const res = await h.post(`/api/users/${u.id}/reactivate`, admin, { opened });
    expect([res.status, res.body.error]).toEqual([409, 'access_changed']);
    expect(await closedAt(u)).not.toBeNull();
    expect(await entries(u, 'user_reactivation')).toEqual([]);
    await h.post(`/api/users/${u.id}/reactivate`, admin, {}).expect(422);
  });

  it('refuses when the access changes while the request waits for that change', async () => {
    const u = await h.newUser([[gz, 'view_only']]);
    await deactivate(u).expect(201);
    const opened = await accessOf(u.id);
    const c = new pg.Client({ connectionString: h.db.url });
    await c.connect();
    try {
      await c.query('begin');
      await c.query('select pg_advisory_xact_lock(7310001)'); // what every change of access holds
      const pending = Promise.resolve(h.post(`/api/users/${u.id}/reactivate`, admin, { opened }));
      await expect.poll(async () => (await h.admin(`select 1 from pg_locks where locktype = 'advisory' and objid = 7310001 and not granted`)).length, { timeout: 10_000 }).toBe(1);
      await c.query(`insert into user_country_roles (user_id, country_id, role) values ($1, $2, 'finance')`, [u.id, gz]);
      await c.query('commit');
      const res = await pending;
      expect([res.status, res.body.error]).toEqual([409, 'access_changed']);
    } finally {
      await c.end();
    }
    expect(await closedAt(u)).not.toBeNull();
  });

  it('is audited once with its reason, also when two admins do it together; an active person is left as they are', async () => {
    const u = await h.newUser([[gz, 'case_worker']]);
    await deactivate(u).expect(201);
    const both = await Promise.all([reactivate(u, { reason: 'back from leave' }), reactivate(u, { reason: 'back from leave' })]);
    expect(both.map((r) => r.status)).toEqual([200, 200]);
    expect((await reactivate(u)).status).toBe(200);
    expect(await closedAt(u)).toBeNull();
    expect(await entries(u, 'user_reactivation')).toEqual([{ reason: 'back from leave', user_id: adminUser.id }]);
  });

  it('two deactivations at the same moment write one entry', async () => {
    const u = await h.newUser([[gz, 'case_worker']]);
    expect((await Promise.all([deactivate(u), deactivate(u)])).map((r) => r.status)).toEqual([201, 201]);
    expect(await entries(u, 'user_deactivation')).toHaveLength(1);
  });

  it('a person who never signed in can be reactivated and sent a new invitation; no sign-in service call is needed for the first', async () => {
    const res = await h.post('/api/users', admin, { email: 'pending@example.org', nameEn: 'Pending', locale: 'en' }).expect(201);
    await deactivate(res.body).expect(201);
    h.idp.fail = true;
    try {
      expect((await reactivate(res.body)).status).toBe(200); // no role: opened is []
    } finally {
      h.idp.fail = false;
    }
    expect((await h.get(`/api/users/${res.body.id}/sign-in-status`, admin).expect(200)).body).toEqual({ applicable: true, firstSignInPending: true });
    await h.post(`/api/users/${res.body.id}/resend-invite`, admin, {}).set('Idempotency-Key', randomUUID()).expect(200);
  });

  it('works while the only country is locked, which stays closed until it is unlocked', async () => {
    const u = await h.newUser([[eg, 'case_worker']]);
    await deactivate(u).expect(201);
    await h.post(`/api/countries/${eg}/lock`, admin, { reason: 'incident' }).expect(201);
    try {
      expect((await reactivate(u)).status).toBe(200);
      expect(await signIn(u)).toBe(403);
    } finally {
      await h.post(`/api/countries/${eg}/unlock`, admin, {}).expect(201);
    }
    expect(await signIn(u)).toBe(201);
  });

  it('families not reassigned are still theirs', async () => {
    const u = await h.newUser([[gz, 'case_worker']]);
    const [f] = await h.admin<{ id: string }>(`insert into households (country_id, status, intake_source, preferred_language, case_worker_id, created_by) values ($1, 'active', 'staff', 'ar', $2, $2) returning id`, [gz, u.id]);
    await h.post(`/api/users/${u.id}/deactivate`, admin, { confirmFamilies: true }).expect(201);
    expect((await reactivate(u)).status).toBe(200);
    expect(await h.admin(`select case_worker_id from households where id = $1`, [f!.id])).toEqual([{ case_worker_id: u.id }]);
  });

  it('a System Admin comes back as System Admin, and counts again for the two that must remain', async () => {
    const third = await h.newUser([[gz, 'system_admin']]);
    await deactivate(third).expect(201);
    const others = await h.admin<{ id: string }>(`select distinct r.user_id as id from user_country_roles r join users u on u.id = r.user_id where r.role = 'system_admin' and u.deactivated_at is null and u.id <> $1`, [adminUser.id]);
    expect(others).toHaveLength(1);
    expect((await deactivate(others[0]!)).body.error).toBe('admin_floor');
    expect((await reactivate(third)).status).toBe(200);
    expect((await h.get('/api/me', await h.login(third)).expect(200)).body.isSystemAdmin).toBe(true);
    await deactivate(others[0]!).expect(201);
  });
});
