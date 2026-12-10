import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startHarness } from '../../../test/harness';

describe('GET /api/me and GET /api/audit', () => {
  let h: Awaited<ReturnType<typeof startHarness>>;
  let gz: string, eg: string;
  beforeAll(async () => {
    h = await startHarness();
    gz = h.country('GZ');
    eg = h.country('EG');
  });
  afterAll(() => h?.stop());

  it('/me returns profile, locale and per-country roles and permissions', async () => {
    const u = await h.newUser([[gz, 'finance']]);
    const s = await h.login(u);
    const res = await h.get('/api/me', s).expect(200);
    expect(res.body).toMatchObject({ id: u.id, email: u.email, locale: 'ar', isSystemAdmin: false });
    expect(res.body.countries).toHaveLength(1);
    expect(res.body.countries[0]).toMatchObject({ countryId: gz, code: 'GZ', roles: ['finance'] });
    expect(res.body.countries[0].permissions).toContain('rates');
    expect(res.body.countries[0].permissions).not.toContain('users');
    await h.withOrigin(h.http().get('/api/me')).expect(401);
  });

  it('/audit needs the audit permission', async () => {
    const f = await h.login(await h.newUser([[gz, 'finance']]));
    await h.get('/api/audit', f).expect(403);
  });

  it('/audit: admins see everything; country managers only their country; pagination; masking', async () => {
    const a = await h.login(await h.newUser([[gz, 'system_admin']]));
    const cmGz = await h.login(await h.newUser([[gz, 'country_manager']]));
    await h.patch(`/api/countries/${gz}/settings`, a, { settings: { a: 1 }, reason: 'gz-reason' }).expect(200);
    await h.patch(`/api/countries/${eg}/settings`, a, { settings: { a: 1 }, reason: 'eg-reason' }).expect(200);

    const all = await h.get('/api/audit?limit=200', a).expect(200);
    const reasons = all.body.items.map((r: { reason: string | null }) => r.reason);
    expect(reasons).toContain('gz-reason');
    expect(reasons).toContain('eg-reason');
    expect(all.body.items.some((r: { tableName: string }) => r.tableName === 'users')).toBe(true);

    const mine = await h.get('/api/audit?limit=200', cmGz).expect(200);
    const mineReasons = mine.body.items.map((r: { reason: string | null }) => r.reason);
    expect(mineReasons).toContain('gz-reason');
    expect(mineReasons).not.toContain('eg-reason');
    expect(mine.body.items.some((r: { tableName: string }) => r.tableName === 'users')).toBe(false);

    const p1 = await h.get('/api/audit?limit=2', a).expect(200);
    expect(p1.body.items).toHaveLength(2);
    expect(p1.body.nextCursor).toBeTruthy();
    const p2 = await h.get(`/api/audit?limit=2&cursor=${p1.body.nextCursor}`, a).expect(200);
    expect(p2.body.items[0].id).not.toBe(p1.body.items[1].id);
    expect(Number(p2.body.items[0].id)).toBeLessThan(Number(p1.body.items[1].id));
    await h.get('/api/audit?cursor=zzz', a).expect(422);
  });

  it('/audit masks country settings for readers without country_settings', async () => {
    const a = await h.login(await h.newUser([[gz, 'system_admin']]));
    const cm = await h.login(await h.newUser([[gz, 'country_manager']]));
    await h.patch(`/api/countries/${gz}/settings`, a, { settings: { secretKey: 'topsecretval' }, reason: 'mask-test' }).expect(200);
    type Body = { items: Array<{ tableName: string; rowId: string; after: { settings?: unknown } | null }> };
    const forAdmin = (await h.get('/api/audit?limit=200', a).expect(200)).body as Body;
    expect(JSON.stringify(forAdmin)).toContain('topsecretval');
    const forCm = (await h.get('/api/audit?limit=200', cm).expect(200)).body as Body;
    const row = forCm.items.find((r) => r.tableName === 'countries' && r.rowId === gz);
    expect(row?.after?.settings).toBe('***');
    expect(JSON.stringify(forCm)).not.toContain('topsecretval');
  });
});
