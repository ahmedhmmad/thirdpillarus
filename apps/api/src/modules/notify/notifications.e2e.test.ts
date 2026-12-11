import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startHarness, type Session } from '../../../test/harness';
import { findUnguardedRoutes, listRoutes } from '../../platform/routes';

describe('staff notifications and the recheck enqueue', () => {
  let h: Awaited<ReturnType<typeof startHarness>>;
  let gz: string;
  let eg: string;
  let a: { id: string };
  let aSession: Session;
  let bSession: Session;
  let aNoteId: string;
  const jobs = (reason: string) =>
    h.admin<{ data: { countryId: string | null; reason: string } }>(`select data from pgboss.job where name = 'zakat.recheck' and data ->> 'reason' = $1`, [reason]);

  beforeAll(async () => {
    h = await startHarness();
    gz = h.country('GZ');
    eg = h.country('EG');
    a = await h.newUser([[gz, 'case_worker']]);
    aSession = await h.login(a);
    bSession = await h.login(await h.newUser([[gz, 'case_worker']]));
    const hh = (await h.admin<{ id: string }>(`insert into households (country_id, status, intake_source, preferred_language) values ($1,'active','staff','ar') returning id`, [gz]))[0]!.id;
    aNoteId = (
      await h.admin<{ id: string }>(`insert into staff_notifications (user_id, country_id, kind, payload) values ($1,$2,'zakat_changes',$3::jsonb) returning id`, [a.id, gz, JSON.stringify({ householdId: hh, runId: hh })])
    )[0]!.id;
  });
  afterAll(() => h?.stop());

  it('the routes are guarded', () => {
    expect(findUnguardedRoutes(listRoutes(h.app))).toEqual([]);
  });

  it('lists only the signed-in user\'s notices with the unread count, and marks them read', async () => {
    const mine = await h.get('/api/notifications', aSession).expect(200);
    expect(mine.body.unread).toBe(1);
    expect(mine.body.items).toHaveLength(1);
    expect(mine.body.items[0]).toMatchObject({ id: aNoteId, countryId: gz, kind: 'zakat_changes', readAt: null });
    expect(Object.keys(mine.body.items[0].payload).sort()).toEqual(['householdId', 'runId']);
    expect((await h.get('/api/notifications', bSession).expect(200)).body).toEqual({ items: [], unread: 0 });

    // somebody else's notice is a 404, not a 403
    await h.post(`/api/notifications/${aNoteId}/read`, bSession).expect(404);
    const read = await h.post(`/api/notifications/${aNoteId}/read`, aSession).expect(201);
    expect(read.body.id).toBe(aNoteId);
    const again = await h.post(`/api/notifications/${aNoteId}/read`, aSession).expect(201);
    expect(again.body.readAt).toBe(read.body.readAt);
    expect((await h.get('/api/notifications', aSession).expect(200)).body.unread).toBe(0);
    await h.post(`/api/notifications/not-a-uuid/read`, aSession).expect(422);
  });

  it('a new settings version queues one zakat.recheck in its transaction', async () => {
    const reviewer = await h.login(await h.newUser([[eg, 'sharia_reviewer']]));
    await h
      .post('/api/zakat/settings', reviewer, {
        countryId: eg, goldNisabGrams: '87.48', silverNisabGrams: '612.36', thresholdMetal: 'gold', priceSource: 'global', banuHashimMayReceive: false,
        reassessMonths: 12, childRule: 'follow_guardian', reason: 'Annual review', reference: 'Fatwa 1',
      })
      .expect(201);
    expect((await jobs('settings')).map((j) => j.data)).toEqual([{ countryId: eg, reason: 'settings' }]);
  });

  it('confirming a day of rates queues one zakat.recheck for that scope', async () => {
    const finance = await h.login(await h.newUser([[eg, 'finance']]));
    const withCountry = (r: ReturnType<typeof h.post>) => r.set('x-country-id', eg);
    const rateDate = '2026-12-01';
    await withCountry(h.post('/api/rates', finance, { rateDate, currency: 'XAU', usdPerUnit: '80', source: 'manual' })).expect(201);
    await withCountry(h.post('/api/rates', finance, { rateDate, currency: 'XAG', usdPerUnit: '1', source: 'manual' })).expect(201);
    await withCountry(h.post('/api/rates/confirm-day', finance, { date: rateDate, reasons: { ratio: 'market dislocation' } })).expect(201);
    expect((await jobs('rates')).map((j) => j.data)).toEqual([{ countryId: null, reason: 'rates' }]);
  });
});
