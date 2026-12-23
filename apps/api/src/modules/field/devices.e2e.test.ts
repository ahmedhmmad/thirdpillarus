import 'reflect-metadata';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { startHarness } from '../../../test/harness';

const VERSION = '1.0.0';

/** Devices: registering, administering (System Admin, Country Manager within their countries), and what the field guard does with each state. */
describe('devices and the field guard', () => {
  let h: Awaited<ReturnType<typeof startHarness>>;
  let gz: string, eg: string;
  let n = 0;
  const id = () => `00000000-0000-4000-8000-${(++n + 0x100).toString(16).padStart(12, '0')}`;
  beforeAll(async () => {
    h = await startHarness();
    gz = h.country('GZ');
    eg = h.country('EG');
  });
  afterAll(() => h?.stop());
  afterEach(() => {
    delete process.env.FIELD_APP_MIN_VERSION;
  });

  const bearer = (token: string, deviceId?: string, version: string | null = VERSION) => {
    const set = (r: ReturnType<typeof h.withOrigin>) => {
      r.set('Authorization', `Bearer ${token}`);
      if (deviceId) r.set('X-Device-Id', deviceId);
      if (version) r.set('X-App-Version', version);
      return r;
    };
    return {
      get: (p: string) => set(h.withOrigin(h.http().get(p))),
      post: (p: string, b: object = {}) => set(h.withOrigin(h.http().post(p))).send(b),
    };
  };
  const reg = (deviceId: string, appVersion = VERSION) => ({ deviceId, platform: 'android', model: 'Pixel 7', osVersion: '14', appVersion });
  /** A user with a phone, signed in as the field app does. */
  const phone = async (roles: Array<[string, string]>) => {
    const u = await h.newUser(roles);
    const deviceId = id();
    const token = await h.loginField(u, deviceId);
    const r = await bearer(token).post('/api/field/devices', reg(deviceId));
    expect(r.status).toBe(201);
    return { u, deviceId, token, api: bearer(token, deviceId) };
  };

  it('registers a phone and lists it for its owner', async () => {
    const p = await phone([[gz, 'case_worker']]);
    const mine = await p.api.get(`/api/users/${p.u.id}/devices`);
    expect(mine.status).toBe(200);
    expect(mine.body.items).toHaveLength(1);
    expect(mine.body.items[0]).toMatchObject({ id: p.deviceId, userId: p.u.id, platform: 'android', model: 'Pixel 7', revokedAt: null, wipedAt: null });
    // registering again refreshes it
    expect((await bearer(p.token).post('/api/field/devices', { ...reg(p.deviceId, '1.1.0'), model: 'Pixel 8' })).body).toMatchObject({ model: 'Pixel 8', appVersion: '1.1.0' });
  });

  it('refuses a phone registered to another user, naming the owner', async () => {
    const a = await phone([[gz, 'case_worker']]);
    const b = await h.newUser([[gz, 'case_worker']]);
    const res = await bearer(await h.loginField(b, a.deviceId)).post('/api/field/devices', reg(a.deviceId));
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ error: 'device_other_user', params: { ownerName: `User ${a.u.email.match(/\d+/)![0]}` } });
    expect(res.body.message).not.toMatch(/[a-z]+_[a-z]+ permission/);
  });

  it('lets a Country Manager revoke a device of a user in their countries, and refuses one outside them', async () => {
    const manager = await h.newUser([[gz, 'country_manager']]);
    const mApi = bearer(await h.loginField(manager, id()));
    const gazaWorker = await phone([[gz, 'case_worker']]);
    const egyptWorker = await phone([[eg, 'case_worker']]);
    const ok = await mApi.post(`/api/devices/${gazaWorker.deviceId}/revoke`, { reason: 'lost on the road' });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ id: gazaWorker.deviceId, revokeReason: 'lost on the road' });
    expect(ok.body.revokedAt).toBeTruthy();
    const no = await mApi.post(`/api/devices/${egyptWorker.deviceId}/revoke`, { reason: 'x' });
    expect(no.status).toBe(403);
    expect(no.body).toMatchObject({ error: 'device_scope', params: { needsRole: 'Country Manager' } });
    expect((await mApi.get(`/api/users/${egyptWorker.u.id}/devices`)).status).toBe(403);
    expect((await mApi.get(`/api/users/${gazaWorker.u.id}/devices`)).body.items[0].revokedAt).toBeTruthy();
    // a case worker cannot administer devices, and an unknown device is 404
    expect((await egyptWorker.api.post(`/api/devices/${gazaWorker.deviceId}/wipe`, { reason: 'x' })).status).toBe(403);
    expect((await mApi.post(`/api/devices/${id()}/revoke`, { reason: 'x' })).status).toBe(404);
    expect((await mApi.post(`/api/devices/${gazaWorker.deviceId}/revoke`, {})).status).toBe(422);
  });

  it('lets a System Admin administer any device, and audits revoke and wipe with their reasons', async () => {
    const admin = await h.newUser([[gz, 'system_admin']]);
    const aApi = bearer(await h.loginField(admin, id()));
    const p = await phone([[eg, 'case_worker']]);
    expect((await aApi.post(`/api/devices/${p.deviceId}/revoke`, { reason: 'left the organisation' })).status).toBe(200);
    expect((await aApi.post(`/api/devices/${p.deviceId}/wipe`, { reason: 'phone stolen' })).body.wipeRequestedAt).toBeTruthy();
    const rows = await h.admin<{ action: string; reason: string; user_id: string }>(
      `select action, reason, user_id from audit_log where kind = 'business' and context->>'deviceId' = $1 order by id`, [p.deviceId]);
    expect(rows).toEqual([
      { action: 'device_revoked', reason: 'left the organisation', user_id: admin.id },
      { action: 'device_wipe_requested', reason: 'phone stolen', user_id: admin.id },
    ]);
  });

  it('does not let a Country Manager act on a System Admin, even one with a role in their country', async () => {
    const manager = await h.newUser([[gz, 'country_manager']]);
    const mApi = bearer(await h.loginField(manager, id()));
    const admin = await phone([[gz, 'system_admin']]);
    const res = await mApi.post(`/api/devices/${admin.deviceId}/revoke`, { reason: 'x' });
    expect(res.status).toBe(403);
    expect(res.body.error).toBe('device_scope');
    expect((await mApi.post(`/api/devices/${admin.deviceId}/wipe`, { reason: 'x' })).status).toBe(403);
    expect((await mApi.get(`/api/users/${admin.u.id}/devices`)).status).toBe(403);
  });

  it('lets a user revoke or wipe their own phone, with a reason, audited like the others', async () => {
    const cw = await phone([[gz, 'case_worker']]);
    expect((await cw.api.post(`/api/devices/${cw.deviceId}/revoke`, {})).status).toBe(422);
    const ok = await cw.api.post(`/api/devices/${cw.deviceId}/revoke`, { reason: 'lost my phone' });
    expect(ok.status).toBe(200);
    expect(ok.body.revokedAt).toBeTruthy();
    const admin = await phone([[gz, 'system_admin']]);
    const w = await admin.api.post(`/api/devices/${admin.deviceId}/wipe`, { reason: 'stolen' });
    expect(w.status).toBe(200);
    expect(w.body.wipeRequestedAt).toBeTruthy();
    const rows = await h.admin<{ action: string; reason: string; user_id: string }>(
      `select action, reason, user_id from audit_log where kind = 'business' and context->>'deviceId' = $1 order by id`, [cw.deviceId]);
    expect(rows).toEqual([{ action: 'device_revoked', reason: 'lost my phone', user_id: cw.u.id }]);
    // someone else's phone outside your countries is still refused
    const other = await phone([[eg, 'case_worker']]);
    const peer = await phone([[gz, 'case_worker']]); // cw's own phone is revoked, so its session is over
    const no = await peer.api.post(`/api/devices/${other.deviceId}/revoke`, { reason: 'x' });
    expect(no.status).toBe(403);
    expect(no.body.error).toBe('device_scope');
  });

  it('cuts the access of a revoked phone: its bearer gets 401 elsewhere while the web session of the same user works, and a new sign-in reaches only the field routes', async () => {
    const admin = await h.newUser([[gz, 'system_admin']]);
    const aApi = bearer(await h.loginField(admin, id()));
    const p = await phone([[gz, 'case_worker']]);
    const web = await h.login(p.u);
    expect((await p.api.get('/api/me')).status).toBe(200);
    expect((await aApi.post(`/api/devices/${p.deviceId}/revoke`, { reason: 'lost' })).status).toBe(200);
    expect((await p.api.get('/api/me')).status).toBe(401);
    expect((await h.get('/api/me', web)).status).toBe(200);
    // the phone signs in again (to send what it recorded): a session for a revoked phone reaches only /api/field
    const again = bearer(await h.loginField(p.u, p.deviceId), p.deviceId);
    const me = await again.get('/api/me');
    expect(me.status).toBe(403);
    expect(me.body.error).toBe('device_revoked');
    expect((await again.get('/api/field/config')).body.error).toBe('device_revoked');
    expect((await again.post('/api/field/sync', {})).status).toBe(422);
    // a wipe order ends the phone's sessions too, and the new session still hears 410
    const w = await phone([[gz, 'case_worker']]);
    await aApi.post(`/api/devices/${w.deviceId}/wipe`, { reason: 'stolen' });
    expect((await w.api.get('/api/me')).status).toBe(401);
    const wApi = bearer(await h.loginField(w.u, w.deviceId), w.deviceId);
    expect((await wApi.get('/api/field/config')).status).toBe(410);
    expect((await wApi.post('/api/field/devices/wiped')).status).toBe(200);
  });

  describe('the field guard', () => {
    it('needs a registered phone of the same user, and the version header', async () => {
      const p = await phone([[gz, 'case_worker']]);
      const other = await h.newUser([[gz, 'case_worker']]);
      const otherApi = bearer(await h.loginField(other, id()), p.deviceId);
      expect((await p.api.get('/api/field/config')).status).toBe(200); // passed the guard
      expect((await bearer(p.token).get('/api/field/config')).body.error).toBe('device_not_registered');
      expect((await bearer(p.token, id()).get('/api/field/config')).status).toBe(403);
      const theirs = await otherApi.get('/api/field/config');
      expect(theirs.status).toBe(403);
      expect(theirs.body.error).toBe('device_not_registered');
      expect(theirs.body.message).not.toContain(p.u.email);
    });

    it('refuses a revoked phone on guarded routes but lets it reach sync', async () => {
      const admin = await h.newUser([[gz, 'system_admin']]);
      const aApi = bearer(await h.loginField(admin, id()));
      const p = await phone([[gz, 'case_worker']]);
      await aApi.post(`/api/devices/${p.deviceId}/revoke`, { reason: 'x' });
      // revoking ended its session; it signs in again and the field guard answers
      const again = bearer(await h.loginField(p.u, p.deviceId), p.deviceId);
      const res = await again.get('/api/field/config');
      expect(res.status).toBe(403);
      expect(res.body).toMatchObject({ error: 'device_revoked' });
      expect((await again.post('/api/field/sync', {})).status).toBe(422);
    });

    it('answers 410 for a phone ordered wiped, accepts its confirmation, and then keeps it blocked', async () => {
      const admin = await h.newUser([[gz, 'system_admin']]);
      const aApi = bearer(await h.loginField(admin, id()));
      const p = await phone([[gz, 'case_worker']]);
      await aApi.post(`/api/devices/${p.deviceId}/wipe`, { reason: 'stolen' });
      const again = bearer(await h.loginField(p.u, p.deviceId), p.deviceId);
      const res = await again.get('/api/field/config');
      expect(res.status).toBe(410);
      expect(res.body.error).toBe('device_wipe');
      expect((await again.post('/api/field/devices/wiped')).status).toBe(200);
      const after = await again.get('/api/field/config');
      expect(after.status).toBe(403);
      expect(after.body.error).toBe('device_revoked');
      const list = await aApi.get(`/api/users/${p.u.id}/devices`);
      expect(list.body.items[0].wipedAt).toBeTruthy();
      expect((await h.admin(`select action from audit_log where kind = 'business' and context->>'deviceId' = $1 order by id`, [p.deviceId])).map((r) => (r as { action: string }).action)).toContain('device_wiped');
    });

    it('answers 426 with the minimum version for an old app, and lets it reach sync', async () => {
      const p = await phone([[gz, 'case_worker']]);
      process.env.FIELD_APP_MIN_VERSION = '1.2.0';
      const res = await p.api.get('/api/field/config');
      expect(res.status).toBe(426);
      expect(res.body).toMatchObject({ error: 'app_update_required', params: { minVersion: '1.2.0' } });
      expect((await bearer(p.token, p.deviceId, '1.2.0').get('/api/field/config')).status).toBe(200);
      expect((await bearer(p.token, p.deviceId, '1.10.0').get('/api/field/config')).status).toBe(200);
      expect((await p.api.post('/api/field/sync', {})).status).toBe(422);
      // registering is also refused for an old app
      expect((await bearer(p.token).post('/api/field/devices', reg(p.deviceId, '1.0.0'))).status).toBe(426);
      expect((await bearer(p.token, undefined, null).post('/api/field/devices', reg(p.deviceId, '1.0.0'))).status).toBe(426);
    });

    it('answers for the phone of the sign-in only: a revoked phone cannot name another phone of the same person', async () => {
      const p = await phone([[gz, 'case_worker']]);
      const spare = id();
      await h.admin(`insert into devices (id, user_id, platform, model, os_version, app_version) values ($1,$2,'android','Pixel','14',$3)`, [spare, p.u.id, VERSION]);
      await h.admin(`update devices set revoked_at = now(), revoked_by = $2, revoke_reason = 'lost' where id = $1`, [p.deviceId, p.u.id]);
      expect((await bearer(p.token, p.deviceId).get('/api/field/config')).body.error).toBe('device_revoked');
      const other = await bearer(p.token, spare).get('/api/field/config');
      expect(other.status).toBe(403);
      expect(other.body.error).toBe('device_not_registered');
    });

    it('does not touch another user phone: they get device_not_registered and the owner row is unchanged', async () => {
      const a = await phone([[gz, 'case_worker']]);
      const before = (await h.admin<{ app_version: string; last_seen_at: Date }>(`select app_version, last_seen_at from devices where id = $1`, [a.deviceId]))[0]!;
      const b = await h.newUser([[gz, 'case_worker']]);
      const res = await bearer(await h.loginField(b, id()), a.deviceId, '9.9.9').get('/api/field/config');
      expect(res.status).toBe(403);
      expect(res.body.error).toBe('device_not_registered');
      const after = (await h.admin<{ app_version: string; last_seen_at: Date }>(`select app_version, last_seen_at from devices where id = $1`, [a.deviceId]))[0]!;
      expect(after).toEqual(before);
    });

    it('refuses a missing or unreadable version without recording it, except on pass-through routes', async () => {
      const p = await phone([[gz, 'case_worker']]);
      const miss = await bearer(p.token, p.deviceId, null).get('/api/field/config');
      expect(miss.status).toBe(426);
      expect(miss.body).toMatchObject({ error: 'app_update_required', params: { minVersion: '0.0.0' } });
      expect((await bearer(p.token, p.deviceId, 'x'.repeat(500)).get('/api/field/config')).status).toBe(426);
      expect((await bearer(p.token, p.deviceId, 'latest').get('/api/field/config')).status).toBe(426);
      // the sync is reachable without a readable version (it validates its own body: 422, not 426)
      expect((await bearer(p.token, p.deviceId, null).post('/api/field/sync', {})).status).toBe(422);
      expect((await h.admin<{ app_version: string }>(`select app_version from devices where id = $1`, [p.deviceId]))[0]!.app_version).toBe(VERSION);
    });

    it('is on every field route, the files and the sync included', async () => {
      const p = await phone([[gz, 'case_worker']]);
      const d = id();
      for (const path of [`/api/field/distributions`, `/api/field/distributions/${d}/changes`, `/api/field/packages/${d}/chunks/0`]) {
        const r = await bearer(p.token, undefined).get(path).set('x-country-id', gz);
        expect(r.status, path).toBe(403);
        expect(r.body.error, path).toBe('device_not_registered');
      }
      for (const path of [`/api/field/distributions/${d}/package`, `/api/field/packages/${d}/complete`, '/api/field/files/presign', '/api/field/files/complete', '/api/field/sync']) {
        const r = await bearer(p.token, undefined).post(path, {}).set('x-country-id', gz);
        expect(r.status, path).toBe(403);
        expect(r.body.error, path).toBe('device_not_registered');
      }
    });

    it('needs a session', async () => {
      expect((await h.withOrigin(h.http().get('/api/field/config')).set('X-Device-Id', id()).set('X-App-Version', VERSION)).status).toBe(401);
    });
  });
});
