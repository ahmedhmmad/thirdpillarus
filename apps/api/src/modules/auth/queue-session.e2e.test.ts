import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FIELD_CLIENT, startHarness } from '../../../test/harness';

type H = Awaited<ReturnType<typeof startHarness>>;
type User = Awaited<ReturnType<H['newUser']>>;
const VERSION = '1.0.0';

/** Queue-only sign-in: what it opens, what it refuses, what it cannot do and when it ends (Phase 3d). */
describe('queue-only sessions', () => {
  let h: H;
  let gz: string, wb: string, eg: string, admin: User;

  const register = async (roles: Array<[string, string]>) => {
    const u = await h.newUser(roles);
    const device = randomUUID();
    const token = await h.loginField(u, device);
    const r = await h.withOrigin(h.http().post('/api/field/devices')).set('Authorization', `Bearer ${token}`).set('X-Device-Id', device).set('X-App-Version', VERSION)
      .send({ deviceId: device, platform: 'android', model: 'Pixel', osVersion: '14', appVersion: VERSION });
    expect(r.status).toBe(201);
    return { u, device };
  };
  const exchange = async (sub: string, deviceId: string, itemIds: string[] = [randomUUID()], aud = FIELD_CLIENT) =>
    h.withOrigin(h.http().post('/api/auth/queue-exchange')).send({ idToken: await h.sign({ sub }, aud), deviceId, itemIds });
  const as = (token: string, device: string) => (r: ReturnType<H['withOrigin']>) =>
    h.withOrigin(r).set('Authorization', `Bearer ${token}`).set('X-Device-Id', device).set('X-App-Version', VERSION).set('x-country-id', gz);
  const audits = (userId: string) => h.admin<{ context: Record<string, unknown>; request_id: string | null }>(
    `select context, request_id from audit_log where action = 'field_queue_opened' and user_id = $1 order by id`, [userId]);
  const sessions = (userId: string) => h.admin(`select 1 from sessions where user_id = $1 and queue_items is not null`, [userId]);
  const revoke = (device: string) => h.admin(`update devices set revoked_at = now(), revoked_by = $2, revoke_reason = 'lost' where id = $1`, [device, admin.id]);
  const orderWipe = (device: string) => h.admin(`update devices set wipe_requested_at = now(), wipe_requested_by = $2, wipe_reason = 'lost' where id = $1`, [device, admin.id]);
  const sync = (token: string, device: string, items: object[]) => as(token, device)(h.http().post('/api/field/sync')).send({ batchId: randomUUID(), deviceId: device, items });
  const presign = (token: string, device: string, collectionId: string) => as(token, device)(h.http().post('/api/field/files/presign'))
    .send({ collectionId, kind: 'family_photo', sha256: 'a'.repeat(64), size: 10, contentType: 'image/jpeg' });

  beforeAll(async () => {
    h = await startHarness();
    [gz, wb, eg] = [h.country('GZ'), h.country('WB'), h.country('EG')];
    admin = await h.newUser([[eg, 'system_admin']]);
  });
  afterAll(() => h?.stop());

  it('writes one audit entry per country of the person, which that country can read, with no item in it', async () => {
    const p = await register([[gz, 'case_worker'], [wb, 'case_worker']]);
    await h.admin(`update users set deactivated_at = now() where id = $1`, [p.u.id]);
    const items = [randomUUID(), randomUUID(), randomUUID()];
    expect((await exchange(p.u.sub, p.device, [...items, items[0]!])).status).toBe(201);
    const rows = await audits(p.u.id);
    expect(rows.map((r) => r.context.countryId).sort()).toEqual([gz, wb].sort());
    for (const r of rows) expect(r.context).toEqual({ countryId: r.context.countryId, deviceId: p.device, itemCount: 3 });
    expect(rows[0]!.request_id).toBeTruthy();

    const read = async (country: string) => {
      const s = await h.login(await h.newUser([[country, 'country_manager']]));
      const list = (await h.get('/api/audit?limit=200', s).expect(200)).body.items as Array<{ action: string; userId: string; context: { countryId: string } }>;
      return list.filter((x) => x.action === 'field_queue_opened' && x.userId === p.u.id).map((x) => x.context.countryId);
    };
    expect(await read(gz)).toEqual([gz]);
    expect(await read(wb)).toEqual([wb]);
    expect(await read(eg)).toEqual([]);
  });

  it('is still audited, for System Admins, when the person no longer has a role anywhere', async () => {
    const p = await register([[gz, 'case_worker']]);
    await h.admin(`delete from user_country_roles where user_id = $1`, [p.u.id]);
    expect((await exchange(p.u.sub, p.device)).status).toBe(201);
    expect((await audits(p.u.id)).map((r) => r.context)).toEqual([{ countryId: null, deviceId: p.device, itemCount: 1 }]);
  });

  it('tells the owner of a revoked or wiping phone, and gives everybody else the same answer whatever the phone', async () => {
    const owner = await register([[gz, 'case_worker']]);
    const revoked = await register([[gz, 'case_worker']]);
    const wiping = await register([[gz, 'case_worker']]);
    await revoke(revoked.device);
    await orderWipe(wiping.device);

    const mine = await exchange(revoked.u.sub, revoked.device);
    expect(mine.status).toBe(403);
    expect(mine.body).toMatchObject({ error: 'device_revoked', params: {} });
    const wipe = await exchange(wiping.u.sub, wiping.device);
    expect(wipe.status).toBe(410);
    expect(wipe.body).toMatchObject({ error: 'device_wipe', params: {} });

    const denied = await Promise.all([
      exchange(owner.u.sub, revoked.device), // someone else's revoked phone
      exchange(owner.u.sub, wiping.device), // someone else's wiping phone
      exchange(revoked.u.sub, owner.device), // someone else's working phone
      exchange(owner.u.sub, randomUUID()), // a phone nobody registered
      exchange('nobody-has-this-sub', owner.device), // an unknown account
      exchange(owner.u.sub, owner.device, undefined, 'test-client-id'), // the web's sign-in
    ]);
    for (const r of denied) {
      expect(r.status).toBe(403);
      expect(r.body).toEqual(denied[0]!.body);
    }
    expect(denied[0]!.body).toMatchObject({ error: 'queue_signin_denied', params: {} });
    expect(denied[0]!.body.message).toMatch(/Country Manager/);
    for (const u of [owner, revoked, wiping]) {
      expect(await sessions(u.u.id)).toHaveLength(0);
      expect(await audits(u.u.id)).toHaveLength(0);
    }
  });

  it('reaches no other route, no item that is not listed, and nothing from another phone', async () => {
    const p = await register([[gz, 'country_manager']]);
    const second = randomUUID();
    await h.admin(`insert into devices (id, user_id, platform, model, os_version, app_version) values ($1,$2,'android','Pixel','14',$3)`, [second, p.u.id, VERSION]);
    const listed = randomUUID();
    const token = (await exchange(p.u.sub, p.device, [listed])).body.token as string;
    const denied = (r: { status: number; body: { error?: string } }) => {
      expect(r.status).toBe(403);
      expect(r.body.error).toBe('queue_signin_denied');
    };
    const call = as(token, p.device);
    for (const path of ['/api/me', '/api/households', '/api/distributions', `/api/distributions/${randomUUID()}`, '/api/audit', '/api/field/config', '/api/field/distributions']) {
      denied(await call(h.http().get(path)));
    }
    denied(await call(h.http().post(`/api/field/distributions/${randomUUID()}/package`)).send({}));
    denied(await call(h.http().post('/api/field/devices/wiped')).send({}));

    const d = randomUUID();
    const item = (type: string, key: string, id: string) => ({ type, distributionId: d, [key]: { id } });
    for (const [type, key] of [['collection', 'collection'], ['assistance', 'assistance'], ['scan_denial', 'denial']] as const) {
      denied(await sync(token, p.device, [item(type, key, listed), item(type, key, randomUUID())]));
    }
    denied(await sync(token, p.device, [item('hub_collection', 'collection', listed)]));
    denied(await presign(token, p.device, randomUUID()));
    denied(await as(token, p.device)(h.http().post('/api/field/files/complete')).send({ collectionId: randomUUID(), kind: 'signature' }));

    // the same person on another of their phones, and the token used as a browser session
    denied(await sync(token, second, [item('collection', 'collection', listed)]));
    expect((await h.withOrigin(h.http().get('/api/me')).set('Cookie', `bms_session=${token}`)).status).toBe(403);
    // the listed item itself gets through to the sync
    expect((await sync(token, p.device, [item('collection', 'collection', listed)])).status).toBe(201);
  });

  it('ends when the phone signs out, after ten minutes, and as soon as the phone is revoked', async () => {
    const listed = randomUUID();
    const item = { type: 'collection', distributionId: randomUUID(), collection: { id: listed } };
    const open = async () => {
      const p = await register([[gz, 'case_worker']]);
      const token = (await exchange(p.u.sub, p.device, [listed])).body.token as string;
      expect((await sync(token, p.device, [item])).status).toBe(201);
      return { p, token };
    };

    const out = await open();
    expect((await as(out.token, out.p.device)(h.http().post('/api/auth/logout')).send({})).status).toBe(201);
    expect((await sync(out.token, out.p.device, [item])).status).toBe(401);

    const old = await open();
    await h.admin(`update sessions set created_at = now() - interval '9 minutes' where user_id = $1`, [old.p.u.id]);
    expect((await sync(old.token, old.p.device, [item])).status).toBe(201);
    await h.admin(`update sessions set created_at = now() - interval '10 minutes' where user_id = $1`, [old.p.u.id]);
    expect((await sync(old.token, old.p.device, [item])).status).toBe(401);

    const lost = await open();
    await revoke(lost.p.device);
    expect((await sync(lost.token, lost.p.device, [item])).status).toBe(401);
  });
});
