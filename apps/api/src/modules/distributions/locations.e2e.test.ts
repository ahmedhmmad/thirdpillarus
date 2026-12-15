import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startHarness, type Session } from '../../../test/harness';
import { findUnguardedRoutes, listRoutes } from '../../platform/routes';

type H = Awaited<ReturnType<typeof startHarness>>;

describe('locations', () => {
  let h: H;
  let gz: string;
  let wb: string;
  let manager: Session;
  let worker: Session;
  let wbManager: Session;
  let viewer: Session;
  const inC = <T extends { set(k: string, v: string): T }>(r: T, c: string) => r.set('x-country-id', c);
  const body = { name: 'Rafah hall', address: 'Salah al-Din St', mapUrl: 'https://maps.google.com/?q=30.0444,31.2357' };

  beforeAll(async () => {
    h = await startHarness();
    gz = h.country('GZ');
    wb = h.country('WB');
    manager = await h.login(await h.newUser([[gz, 'country_manager']]));
    worker = await h.login(await h.newUser([[gz, 'case_worker']]));
    viewer = await h.login(await h.newUser([[gz, 'view_only']]));
    wbManager = await h.login(await h.newUser([[wb, 'country_manager']]));
  });
  afterAll(() => h?.stop());

  it('every route of the real AppModule is guarded', () => {
    expect(findUnguardedRoutes(listRoutes(h.app))).toEqual([]);
  });

  it('lets a Country Manager save a location with a Google Maps link', async () => {
    const res = await inC(h.post('/api/locations', manager, body), gz).expect(201);
    expect(res.body).toMatchObject({ name: 'Rafah hall', countryId: gz, active: true, usedBy: 0, mapUrl: body.mapUrl });
    for (const url of ['https://www.google.com/maps/place/x', 'https://maps.app.goo.gl/abc', 'https://goo.gl/maps/abc', 'https://maps.google.ps/?q=1,2']) {
      await inC(h.post('/api/locations', manager, { ...body, mapUrl: url }), gz).expect(201);
    }
  });

  it('refuses another host with 422 map_url_invalid and the allowed hosts', async () => {
    for (const mapUrl of ['https://evil.example/maps', 'http://maps.google.com/?q=1', 'https://google.com.evil.example/maps', 'not a url']) {
      const res = await inC(h.post('/api/locations', manager, { ...body, mapUrl }), gz).expect(422);
      expect(res.body).toMatchObject({ error: 'map_url_invalid', params: { allowedHosts: expect.stringContaining('maps.app.goo.gl') } });
      expect(res.body.message).toBeTruthy();
    }
    const [{ id }] = (await inC(h.get('/api/locations?q=rafah', manager), gz).expect(200)).body.items;
    const res = await inC(h.patch(`/api/locations/${id}`, manager, { mapUrl: 'https://evil.example/maps' }), gz).expect(422);
    expect(res.body.error).toBe('map_url_invalid');
  });

  it('refuses a Case Worker with 403 naming the missing permission, and still lets them read', async () => {
    const res = await inC(h.post('/api/locations', worker, body), gz).expect(403);
    expect(res.body).toMatchObject({ error: 'permission_denied', missingPermission: 'locations' });
    await inC(h.patch('/api/locations/00000000-0000-0000-0000-000000000000', worker, { name: 'x' }), gz).expect(403);
    expect((await inC(h.get('/api/locations', worker), gz).expect(200)).body.items.length).toBeGreaterThan(0);
    await inC(h.get('/api/locations', viewer), gz).expect(403);
  });

  it('hides a location of another country, from the list and from edits', async () => {
    const mine = (await inC(h.post('/api/locations', manager, { ...body, name: 'GZ only' }), gz).expect(201)).body;
    const theirs = (await inC(h.post('/api/locations', wbManager, { ...body, name: 'WB only' }), wb).expect(201)).body;
    const names = (await inC(h.get('/api/locations?limit=200', manager), gz).expect(200)).body.items.map((l: { name: string }) => l.name);
    expect(names).toContain('GZ only');
    expect(names).not.toContain('WB only');
    await inC(h.patch(`/api/locations/${theirs.id}`, manager, { name: 'hijack' }), gz).expect(404);
    // a country the user does not belong to is refused by the guard
    await inC(h.get('/api/locations', manager), wb).expect(403);
    await inC(h.patch(`/api/locations/${mine.id}`, wbManager, { name: 'hijack' }), wb).expect(404);
    expect((await h.admin(`select name from locations where id = $1`, [theirs.id]))[0]).toMatchObject({ name: 'WB only' });
  });

  it('leaves deactivated locations out of ?active=true, and searches by name', async () => {
    const loc = (await inC(h.post('/api/locations', manager, { ...body, name: 'Old school yard' }), gz).expect(201)).body;
    const off = await inC(h.patch(`/api/locations/${loc.id}`, manager, { active: false }), gz).expect(200);
    expect(off.body.active).toBe(false);
    const active = (await inC(h.get('/api/locations?active=true&limit=200', manager), gz).expect(200)).body.items;
    expect(active.map((l: { id: string }) => l.id)).not.toContain(loc.id);
    const all = (await inC(h.get('/api/locations?limit=200', manager), gz).expect(200)).body.items;
    expect(all.map((l: { id: string }) => l.id)).toContain(loc.id);
    const found = (await inC(h.get('/api/locations?q=SCHOOL', manager), gz).expect(200)).body.items;
    expect(found.map((l: { id: string }) => l.id)).toEqual([loc.id]);
    await inC(h.get('/api/locations?active=maybe', manager), gz).expect(422);
  });

  it('pages with a keyset cursor and audits changes', async () => {
    const p1 = (await inC(h.get('/api/locations?limit=2', manager), gz).expect(200)).body;
    expect(p1.items).toHaveLength(2);
    expect(p1.nextCursor).toBeTruthy();
    const p2 = (await inC(h.get(`/api/locations?limit=2&cursor=${p1.nextCursor}`, manager), gz).expect(200)).body;
    expect(p2.items.map((l: { id: string }) => l.id)).not.toContain(p1.items[0].id);
    const audited = await h.admin(`select count(*)::int n from audit_log where table_name = 'locations'`);
    expect(audited[0]!.n).toBeGreaterThan(0);
  });

  it('clears the directions with null, and keeps the other fields', async () => {
    const made = (await inC(h.post('/api/locations', manager, { ...body, directions: 'Next to the mosque' }), gz).expect(201)).body;
    expect(made.directions).toBe('Next to the mosque');
    const res = await inC(h.patch(`/api/locations/${made.id}`, manager, { directions: null }), gz).expect(200);
    expect(res.body).toMatchObject({ directions: null, name: body.name, mapUrl: body.mapUrl });
  });
});
