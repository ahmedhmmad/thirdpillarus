import 'reflect-metadata';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startHarness } from '../../../test/harness';

const DEVICE = '00000000-0000-4000-8000-0000000000aa';

/** The field app signs in with a bearer token (client: 'field'): no cookie, no CSRF header, and the same checks as the web. */
describe('bearer sessions', () => {
  let h: Awaited<ReturnType<typeof startHarness>>;
  beforeAll(async () => {
    h = await startHarness();
  });
  afterAll(() => h?.stop());

  const exchange = async (u: { email: string; sub: string }, extra: object) =>
    h.withOrigin(h.http().post('/api/auth/exchange')).send({ idToken: await h.sign({ sub: u.sub, email: u.email, email_verified: true }), ...extra });

  it('returns a token and no cookie for client field, and refuses it without a device id', async () => {
    const u = await h.newUser([[h.country('GZ'), 'case_worker']]);
    const res = await exchange(u, { client: 'field', deviceId: DEVICE });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ userId: u.id });
    expect(typeof res.body.token).toBe('string');
    expect(res.headers['set-cookie']).toBeUndefined();
    const bad = await exchange(u, { client: 'field' });
    expect(bad.status).toBe(422);
    // the web exchange is unchanged: a cookie and no token in the body
    const web = await exchange(u, {});
    expect(web.status).toBe(201);
    expect(web.headers['set-cookie']).toBeDefined();
    expect(web.body.token).toBeUndefined();
  });

  it('works as a bearer on a read and on a POST without a CSRF header', async () => {
    const u = await h.newUser([[h.country('GZ'), 'case_worker']]);
    const token = await h.loginField(u, DEVICE);
    const me = await h.withOrigin(h.http().get('/api/me')).set('Authorization', `Bearer ${token}`);
    expect(me.status).toBe(200);
    const out = await h.withOrigin(h.http().post('/api/auth/logout')).set('Authorization', `Bearer ${token}`);
    expect(out.status).toBe(201);
    expect((await h.withOrigin(h.http().get('/api/me')).set('Authorization', `Bearer ${token}`)).status).toBe(401);
  });

  it('still needs the CSRF header for a cookie session, and a bad bearer is refused', async () => {
    const u = await h.newUser([[h.country('GZ'), 'case_worker']]);
    const c = await h.login(u);
    const noCsrf = await h.withOrigin(h.http().post('/api/auth/logout')).set('Cookie', `bms_session=${c.session}`);
    expect(noCsrf.status).toBe(403);
    // a bearer is read only when there is no cookie: a cookie session plus a Bearer header is still a cookie session
    const both = await h.withOrigin(h.http().post('/api/auth/logout')).set('Cookie', `bms_session=${c.session}`).set('Authorization', `Bearer ${c.session}`);
    expect(both.status).toBe(403);
    expect((await h.withOrigin(h.http().get('/api/me')).set('Authorization', 'Bearer nope')).status).toBe(401);
  });

  it('refuses a deactivated user a field token, as on the web', async () => {
    const u = await h.newUser([[h.country('GZ'), 'case_worker']]);
    await h.admin(`update users set deactivated_at = now() where id = $1`, [u.id]);
    expect((await exchange(u, { client: 'field', deviceId: DEVICE })).status).toBe(403);
    expect((await exchange(u, {})).status).toBe(403);
  });
});
