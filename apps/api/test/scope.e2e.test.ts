import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startHarness } from './harness';

describe('session scope comes only from the verified session', () => {
  let h: Awaited<ReturnType<typeof startHarness>>;
  let gz: string, eg: string, wb: string;
  beforeAll(async () => {
    h = await startHarness();
    gz = h.country('GZ');
    eg = h.country('EG');
    wb = h.country('WB');
  });
  afterAll(() => h?.stop());

  const reasonsOf = (body: { items: Array<{ reason: string | null }> }) => body.items.map((r) => r.reason);

  it('a user with roles in two countries gets exactly those two, and sees audit rows only from them', async () => {
    const admin = await h.login(await h.newUser([[gz, 'system_admin']]));
    for (const [id, reason] of [[gz, 'scope-gz'], [eg, 'scope-eg'], [wb, 'scope-wb']] as const) {
      await h.patch(`/api/countries/${id}/settings`, admin, { settings: { a: 1 }, reason }).expect(200);
    }
    const u = await h.newUser([[gz, 'country_manager'], [eg, 'country_manager']]);
    const s = await h.login(u);
    const me = await h.get('/api/me', s).expect(200);
    expect(me.body.countries.map((c: { countryId: string }) => c.countryId).sort()).toEqual([gz, eg].sort());
    const audit = await h.get('/api/audit?limit=200', s).expect(200);
    const reasons = reasonsOf(audit.body);
    expect(reasons).toContain('scope-gz');
    expect(reasons).toContain('scope-eg');
    expect(reasons).not.toContain('scope-wb');
  });

  it('client-supplied user or country identifiers cannot change the session user or ctx.countryIds', async () => {
    const adminUser = await h.newUser([[gz, 'system_admin']]);
    const admin = await h.login(adminUser);
    await h.patch(`/api/countries/${wb}/settings`, admin, { settings: { a: 2 }, reason: 'spoof-wb' }).expect(200);

    const victim = await h.newUser([[gz, 'country_manager']]);
    const s = await h.login(victim);
    const spoof = (r: ReturnType<typeof h.get>) =>
      r.set('x-user-id', adminUser.id).set('x-bms-user-id', adminUser.id).set('x-country-ids', `${gz},${eg},${wb}`)
        .set('x-country-id', wb).set('x-forwarded-user', adminUser.id);
    const me = await spoof(h.get(`/api/me?userId=${adminUser.id}&countryIds=${wb}`, s)).expect(200);
    expect(me.body.id).toBe(victim.id);
    expect(me.body.isSystemAdmin).toBe(false);
    expect(me.body.countries.map((c: { countryId: string }) => c.countryId)).toEqual([gz]);
    const audit = await spoof(h.get('/api/audit?limit=200', s)).expect(200);
    expect(reasonsOf(audit.body)).not.toContain('spoof-wb');
    await spoof(h.get('/api/users', s)).expect(403);
  });
});
