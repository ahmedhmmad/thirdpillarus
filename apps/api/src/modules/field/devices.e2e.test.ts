import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { startHarness } from '../../../test/harness';

const VERSION = '1.0.0';

/** Devices: registering, administering (one's own phone, or a System Admin), and what the field guard does with each state. */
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

  it('lets a Country Manager revoke or wipe only their own phone: another person\'s, also in their country, is for a System Admin', async () => {
    const manager = await phone([[gz, 'country_manager']]);
    const mApi = manager.api;
    const gazaWorker = await phone([[gz, 'case_worker']]);
    const egyptWorker = await phone([[eg, 'case_worker']]);
    for (const p of [gazaWorker, egyptWorker]) {
      for (const r of [
        await mApi.post(`/api/devices/${p.deviceId}/revoke`, { reason: 'x' }), await mApi.post(`/api/devices/${p.deviceId}/wipe`, { reason: 'x' }), await mApi.get(`/api/users/${p.u.id}/devices`),
      ]) {
        expect(r.status).toBe(403);
        expect(r.body).toMatchObject({ error: 'device_scope', params: { needsRole: 'System Admin' } });
        expect(r.body.message).not.toContain('Country Manager');
      }
      expect(await h.admin(`select revoked_at, wipe_requested_at from devices where id = $1`, [p.deviceId])).toEqual([{ revoked_at: null, wipe_requested_at: null }]);
    }
    expect((await mApi.get(`/api/users/${manager.u.id}/devices`)).body.items).toHaveLength(1);
    // a case worker cannot administer devices, and an unknown device is 404
    expect((await egyptWorker.api.post(`/api/devices/${gazaWorker.deviceId}/wipe`, { reason: 'x' })).status).toBe(403);
    expect((await mApi.post(`/api/devices/${id()}/revoke`, { reason: 'x' })).status).toBe(404);
    expect((await mApi.post(`/api/devices/${gazaWorker.deviceId}/revoke`, {})).status).toBe(422);
    const own = await mApi.post(`/api/devices/${manager.deviceId}/revoke`, { reason: 'lost on the road' });
    expect(own.status).toBe(200);
    expect(own.body).toMatchObject({ id: manager.deviceId, revokeReason: 'lost on the road' });
    expect(own.body.revokedAt).toBeTruthy();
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

  it('cuts the access of a revoked phone: its bearer gets 403 elsewhere while the web session of the same user works, and a new sign-in reaches only the field routes', async () => {
    const admin = await h.newUser([[gz, 'system_admin']]);
    const aApi = bearer(await h.loginField(admin, id()));
    const p = await phone([[gz, 'case_worker']]);
    const web = await h.login(p.u);
    expect((await p.api.get('/api/me')).status).toBe(200);
    expect((await aApi.post(`/api/devices/${p.deviceId}/revoke`, { reason: 'lost' })).status).toBe(200);
    expect(await p.api.get('/api/me')).toMatchObject({ status: 403, body: { error: 'device_revoked' } });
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
    expect(await w.api.get('/api/me')).toMatchObject({ status: 403, body: { error: 'device_revoked' } });
    const wApi = bearer(await h.loginField(w.u, w.deviceId), w.deviceId);
    expect((await wApi.get('/api/field/config')).status).toBe(410);
    expect((await wApi.post('/api/field/devices/wiped')).status).toBe(200);
  });

  describe('an order reaches the phone without a sign-in', () => {
    /** Orders the phone revoked or wiped through the API, which also ends its sign-ins. */
    const order = async (deviceId: string, what: 'revoke' | 'wipe') => {
      const aApi = bearer(await h.loginField(await h.newUser([[gz, 'system_admin']]), id()));
      expect((await aApi.post(`/api/devices/${deviceId}/${what}`, { reason: 'lost' })).status).toBe(200);
      return aApi;
    };
    const age = (deviceId: string) => h.admin(`update sessions set created_at = created_at - interval '3 days', last_seen_at = last_seen_at - interval '3 days' where device_id = $1`, [deviceId]);
    const answer = async (r: PromiseLike<{ status: number; body: { error?: string } }>) => { const x = await r; return [x.status, x.body.error]; };
    const ended = async (deviceId: string) => (await h.admin<{ n: number }>(`select count(*)::int as n from sessions where device_id = $1 and ended_at is null`, [deviceId]))[0]!.n === 0;

    it('the token the phone already had hears the order', async () => {
      const wiped = await phone([[gz, 'case_worker']]);
      await order(wiped.deviceId, 'wipe');
      expect(await answer(wiped.api.get('/api/field/config'))).toEqual([410, 'device_wipe']);
      expect(await answer(wiped.api.get('/api/me'))).toEqual([403, 'device_revoked']);
      const revoked = await phone([[gz, 'case_worker']]);
      await order(revoked.deviceId, 'revoke');
      expect(await answer(revoked.api.get('/api/field/config'))).toEqual([403, 'device_revoked']);
      expect(await answer(revoked.api.get('/api/me'))).toEqual([403, 'device_revoked']);
      expect(await ended(revoked.deviceId)).toBe(true); // heard, not opened again
    });

    it('also when that sign-in had expired', async () => {
      const before = await phone([[gz, 'case_worker']]);
      await age(before.deviceId);
      await order(before.deviceId, 'wipe');
      expect(await answer(before.api.get('/api/field/config'))).toEqual([410, 'device_wipe']);
      const after = await phone([[gz, 'case_worker']]);
      await age(after.deviceId);
      expect((await after.api.get('/api/field/config')).status).toBe(401);
      expect(await ended(after.deviceId)).toBe(true);
      await order(after.deviceId, 'wipe');
      expect(await answer(after.api.get('/api/field/config'))).toEqual([410, 'device_wipe']);
      // a sign-in made after the order that then expires
      const again = bearer(await h.loginField(after.u, after.deviceId), after.deviceId);
      await age(after.deviceId);
      expect(await answer(again.get('/api/field/config'))).toEqual([410, 'device_wipe']);
      expect(await ended(after.deviceId)).toBe(true);
    });

    it('also when the person was deactivated, or their only country is locked', async () => {
      const left = await phone([[gz, 'case_worker']]);
      await order(left.deviceId, 'wipe');
      const again = bearer(await h.loginField(left.u, left.deviceId), left.deviceId); // open when the account is closed
      await h.admin(`update users set deactivated_at = now() where id = $1`, [left.u.id]);
      expect(await answer(left.api.get('/api/field/config'))).toEqual([410, 'device_wipe']);
      expect(await answer(again.get('/api/field/config'))).toEqual([410, 'device_wipe']);
      const locked = await phone([[eg, 'case_worker']]);
      await order(locked.deviceId, 'wipe');
      const open = bearer(await h.loginField(locked.u, locked.deviceId), locked.deviceId);
      await h.admin(`update countries set locked_at = now() where id = $1`, [eg]);
      try {
        expect(await answer(locked.api.get('/api/field/config'))).toEqual([410, 'device_wipe']);
        expect(await answer(open.get('/api/field/config'))).toEqual([410, 'device_wipe']);
      } finally {
        await h.admin(`update countries set locked_at = null where id = $1`, [eg]);
      }
    });

    it.each(['revoke', 'wipe'] as const)('it opens nothing else (%s)', async (what) => {
      const p = await phone([[gz, 'case_worker']]);
      await order(p.deviceId, what);
      const d = id();
      for (const path of ['/api/field/distributions', `/api/field/distributions/${d}/changes`, `/api/field/packages/${d}/chunks/0`, '/api/households', `/api/users/${p.u.id}/devices`]) {
        expect([403, 410], path).toContain((await p.api.get(path).set('x-country-id', gz)).status);
      }
      expect([403, 410]).toContain((await p.api.post(`/api/field/distributions/${d}/package`).set('x-country-id', gz)).status);
      expect(await answer(p.api.post('/api/field/devices', reg(p.deviceId)))).toEqual([403, 'device_revoked']);
      for (const path of ['/api/me', '/api/field/config']) expect((await h.get(path, { session: p.token, csrf: '' })).status, path).toBe(401);
    });

    it('the phone confirms with it', async () => {
      const p = await phone([[gz, 'case_worker']]);
      const aApi = await order(p.deviceId, 'wipe');
      expect((await p.api.post('/api/field/devices/wiped')).status).toBe(200);
      expect((await aApi.get(`/api/users/${p.u.id}/devices`)).body.items[0].wipedAt).toBeTruthy();
      expect(await answer(p.api.get('/api/field/config'))).toEqual([403, 'device_revoked']);
      expect((await p.api.post('/api/field/devices/wiped')).status).toBe(200); // its first answer may have been lost
    });

    it('without an order an ended or expired token stays 401', async () => {
      const out = await phone([[gz, 'case_worker']]);
      expect((await out.api.post('/api/auth/logout')).status).toBeLessThan(300);
      const old = await phone([[gz, 'case_worker']]);
      await age(old.deviceId);
      for (const p of [out, old]) {
        for (const path of ['/api/field/config', '/api/me', '/api/field/config']) expect((await p.api.get(path)).status, path).toBe(401);
        expect((await p.api.post('/api/field/sync', {})).status).toBe(401);
      }
    });

    it('a token whose session names someone else\'s blocked phone gets nothing', async () => {
      const owner = await phone([[gz, 'case_worker']]);
      const other = bearer(await h.loginField(await h.newUser([[gz, 'case_worker']]), owner.deviceId), owner.deviceId);
      await order(owner.deviceId, 'wipe');
      expect(await answer(other.get('/api/field/config'))).toEqual([403, 'device_not_registered']);
      for (const path of ['/api/field/sync', '/api/field/devices/wiped']) expect(await answer(other.post(path)), path).toEqual([403, 'device_not_registered']);
      expect(await h.admin(`select wiped_at from devices where id = $1`, [owner.deviceId])).toEqual([{ wiped_at: null }]);
    });

    it('an order given during a request is heard, not a 401', async () => {
      const p = await phone([[gz, 'case_worker']]);
      const c = new pg.Client({ connectionString: h.db.url });
      await c.connect();
      try {
        await c.query('begin');
        await c.query(`update devices set wipe_requested_at = now(), wipe_requested_by = $2, wipe_reason = 'lost' where id = $1`, [p.deviceId, p.u.id]);
        await c.query(`update sessions set ended_at = now() where device_id = $1`, [p.deviceId]);
        const asked = answer(p.api.get('/api/field/config'));
        await vi.waitFor(async () => expect(await h.admin(`select 1 from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock' and query like 'update sessions set last_seen_at%'`)).toHaveLength(1), { timeout: 10_000, interval: 50 });
        await c.query('commit');
        expect(await asked).toEqual([410, 'device_wipe']);
      } finally {
        await c.end();
      }
    });
  });

  describe('a country lock reaches a phone whose sign-in is over', () => {
    type Phone = Awaited<ReturnType<typeof phone>>;
    let wb: string, programId: string;
    let lock: (on: boolean) => Promise<void>;
    beforeAll(async () => {
      wb = h.country('WB');
      programId = (await h.admin<{ id: string }>(`insert into programs (code, name_ar, name_en, one_off) values ($1,'برنامج','Program',true) returning id`, [`P-${randomUUID().slice(0, 8)}`]))[0]!.id;
      const admin = await h.login(await h.newUser([[gz, 'system_admin']]));
      lock = async (on) => { await h.post(`/api/countries/${wb}/${on ? 'lock' : 'unlock'}`, admin, on ? { reason: 'drill' } : {}).expect(201); };
    });
    const locked = async (run: () => Promise<void>) => {
      await lock(true);
      try { await run(); } finally { await lock(false); }
    };
    /** A list of `country` that this phone downloaded. */
    const downloaded = async (p: Phone, country: string) => {
      const l = (await h.admin<{ id: string }>(`insert into locations (country_id, name, address, map_url) values ($1,'Hall','Main St','https://maps.google.com/?q=1,2') returning id`, [country]))[0]!.id;
      const d = (await h.admin<{ id: string }>(`insert into distributions (country_id, ref_code, program_id, title, status, date, location_id, fund_rule, funding_source, unit, currency)
        values ($1,$2,$3,'Cash','pending',current_date,$4,'zakat_and_sadaqah','pool','household','ILS') returning id`, [country, `DV-${randomUUID().slice(0, 8)}`, programId, l]))[0]!.id;
      await h.admin(`insert into field_packages (distribution_id, country_id, device_id, user_id, chunk_count) values ($1,$2,$3,$4,0)`, [d, country, p.deviceId, p.u.id]);
      return d;
    };
    const path = (d: string) => `/api/field/distributions/${d}/changes`;
    const changes = (p: { api: Phone['api'] }, d: string, country = wb) => p.api.get(path(d)).set('x-country-id', country);
    const config = async (p: Phone) => { const r = await p.api.get('/api/field/config').set('Accept-Language', 'en'); return [r.status, r.body.error, r.body.params?.countryName]; };
    const openSessions = async (p: Phone) => (await h.admin(`select 1 from sessions where device_id = $1 and ended_at is null`, [p.deviceId])).length;
    const age = (p: Phone) => h.admin(`update sessions set created_at = created_at - interval '3 days', last_seen_at = last_seen_at - interval '3 days' where device_id = $1`, [p.deviceId]);
    const LOCKED = [423, 'country_locked', 'West Bank'];

    /** The phone hears "delete" and the country's name; its sign-in stays over. */
    const hears = async (p: Phone, d: string) => {
      const r = await changes(p, d);
      expect(r.status).toBe(200);
      expect(r.body).toMatchObject({ wipe: 'distribution', wipeReason: 'lockdown' });
      expect(r.body.distribution).toBeUndefined();
      expect(await config(p)).toEqual(LOCKED);
      expect((await p.api.get('/api/me')).status).toBe(401);
      expect(await openSessions(p)).toBe(0);
    };

    it('when the person\'s only country is locked; the online handover stays 401, so the phone saves it', async () => {
      const p = await phone([[wb, 'case_worker']]);
      const d = await downloaded(p, wb);
      await locked(async () => {
        await hears(p, d);
        expect((await p.api.post(`/api/distributions/${d}/collections`).set('x-country-id', wb)).status).toBe(401);
        const seen = await h.admin(`select last_seen_at from sessions where device_id = $1`, [p.deviceId]);
        await hears(p, d);
        expect(await h.admin(`select last_seen_at from sessions where device_id = $1`, [p.deviceId])).toEqual(seen);
        const ar = await p.api.get('/api/field/config').set('Accept-Language', 'ar');
        expect(ar.body.params.countryName).toBe((await h.admin<{ name_ar: string }>(`select name_ar from countries where id = $1`, [wb]))[0]!.name_ar);
      });
      // after unlocking the old sign-in opens nothing, and a new one works
      expect((await changes(p, d)).status).toBe(401);
      expect((await config(p))[0]).toBe(401);
      const again = bearer(await h.loginField(p.u, p.deviceId), p.deviceId);
      expect((await again.get('/api/field/config')).status).toBe(200);
    });

    it('when the sign-in expired, the person was deactivated, or may unlock the country on the web', async () => {
      const [old, left] = [await phone([[wb, 'case_worker']]), await phone([[wb, 'case_worker']])];
      const manager = await phone([[wb, 'country_manager']]);
      await h.admin(`insert into user_permission_overrides (user_id, country_id, permission, effect) values ($1,$2,'country_lock','grant')`, [manager.u.id, wb]);
      const web = await h.login(manager.u);
      const lists = [await downloaded(old, wb), await downloaded(left, wb), await downloaded(manager, wb)] as const;
      await age(old);
      await h.admin(`update users set deactivated_at = now() where id = $1`, [left.u.id]);
      await lock(true);
      try {
        await hears(old, lists[0]);
        await hears(left, lists[1]);
        await hears(manager, lists[2]);
      } finally {
        await h.post(`/api/countries/${wb}/unlock`, web, {}).expect(201);
      }
    });

    it('an expired sign-in of someone with two countries hears it for the locked one only', async () => {
      const p = await phone([[wb, 'case_worker'], [gz, 'case_worker']]);
      const [d, open] = [await downloaded(p, wb), await downloaded(p, gz)];
      await age(p);
      await locked(async () => {
        await hears(p, d);
        expect((await changes(p, open, gz)).status).toBe(401);
        expect((await p.api.get('/api/field/config').set('x-country-id', gz)).status).toBe(401);
        expect((await changes(p, open)).status).toBe(404); // the open country's list, asked for as the locked one's
      });
    });

    it('nothing downloaded there, a stranger\'s token or phone, or the token in a cookie: refused without a country name', async () => {
      const none = await phone([[wb, 'case_worker']]);
      const p = await phone([[wb, 'case_worker']]);
      const d = await downloaded(p, wb);
      const thief = bearer(await h.loginField(await h.newUser([[wb, 'case_worker']]), p.deviceId), p.deviceId);
      await locked(async () => {
        const tries = [
          none.api.get('/api/field/config'), changes(none, d), thief.get('/api/field/config'), changes({ api: thief }, d),
          bearer('no-such-token', p.deviceId).get('/api/field/config'), bearer(p.token, none.deviceId).get('/api/field/config'), bearer(p.token).get('/api/field/config'),
          bearer(p.token, none.deviceId).post('/api/field/sync', {}),
          h.get('/api/field/config', { session: p.token, csrf: '' }).set('X-Device-Id', p.deviceId).set('X-App-Version', VERSION),
        ];
        for (const [i, t] of tries.entries()) {
          const r = await t;
          expect(r.status, String(i)).toBe(401);
          expect(JSON.stringify(r.body), String(i)).not.toContain('West Bank');
        }
        await hears(p, d);
      });
    });

    it('it opens nothing else', async () => {
      const p = await phone([[wb, 'country_manager']]);
      const d = await downloaded(p, wb);
      await locked(async () => {
        const pack = randomUUID();
        for (const url of ['/api/field/distributions', `/api/field/packages/${pack}/chunks/0`]) {
          expect([(await p.api.get(url).set('x-country-id', wb)).status, url]).toEqual([423, url]);
        }
        for (const url of [`/api/field/distributions/${d}/package`, `/api/field/packages/${pack}/complete`, `/api/field/distributions/${d}/supervisor-pin`, '/api/field/devices/wiped']) {
          expect([(await p.api.post(url).set('x-country-id', wb)).status, url]).toEqual([423, url]);
        }
        expect((await p.api.post('/api/field/devices', reg(p.deviceId))).status).toBe(423);
        for (const url of ['/api/households', `/api/distributions/${d}`, `/api/users/${p.u.id}/devices`]) {
          expect([(await p.api.get(url).set('x-country-id', wb)).status, url]).toEqual([401, url]);
        }
        expect(await h.admin(`select wiped_at from devices where id = $1`, [p.deviceId])).toEqual([{ wiped_at: null }]);
      });
    });

    it('a phone that was revoked or ordered wiped still hears that order', async () => {
      const aApi = bearer(await h.loginField(await h.newUser([[gz, 'system_admin']]), id()));
      const [revoked, wiped] = [await phone([[wb, 'case_worker']]), await phone([[wb, 'case_worker']])];
      const lists = [await downloaded(revoked, wb), await downloaded(wiped, wb)] as const;
      await locked(async () => {
        expect((await aApi.post(`/api/devices/${revoked.deviceId}/revoke`, { reason: 'lost' })).status).toBe(200);
        expect((await aApi.post(`/api/devices/${wiped.deviceId}/wipe`, { reason: 'lost' })).status).toBe(200);
        for (const r of [await revoked.api.get('/api/field/config'), await changes(revoked, lists[0])]) expect([r.status, r.body.error]).toEqual([403, 'device_revoked']);
        for (const r of [await wiped.api.get('/api/field/config'), await changes(wiped, lists[1])]) expect([r.status, r.body.error]).toEqual([410, 'device_wipe']);
      });
    });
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
