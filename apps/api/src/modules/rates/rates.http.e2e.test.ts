import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startHarness } from '../../../test/harness';

describe('POST /api/rates country scoping over HTTP', () => {
  let h: Awaited<ReturnType<typeof startHarness>>;
  beforeAll(async () => { h = await startHarness(); });
  afterAll(() => h?.stop());

  it('stores country_id for a country-specific metal rate and null for a global one', async () => {
    const eg = h.country('EG');
    const f = await h.login(await h.newUser([[eg, 'finance']]));
    const withHeader = (r: ReturnType<typeof h.post>) => r.set('x-country-id', eg);
    const local = await withHeader(h.post('/api/rates', f, { rateDate: '2026-12-01', currency: 'XAU', countryId: eg, usdPerUnit: '80', source: 'manual' })).expect(201);
    const global = await withHeader(h.post('/api/rates', f, { rateDate: '2026-12-01', currency: 'XAG', usdPerUnit: '1', source: 'manual' })).expect(201);
    const rows = await h.admin<{ id: string; country_id: string | null }>(`select id, country_id from rates where id = any($1)`, [[local.body.id, global.body.id]]);
    expect(rows.find((r) => r.id === local.body.id)?.country_id).toBe(eg);
    expect(rows.find((r) => r.id === global.body.id)?.country_id).toBeNull();
  });

  describe('a rate of a country needs the permission in that country', () => {
    const at = (r: ReturnType<typeof h.post>, countryId: string) => r.set('x-country-id', countryId);
    const code = (r: { status: number; body: { error?: string } }) => [r.status, r.body.error];
    const gold = (rateDate: string, countryId?: string) => ({ rateDate, currency: 'XAU', usdPerUnit: '80', source: 'manual', ...(countryId ? { countryId } : {}) });

    it('Finance of Gaza who is only a case worker in Egypt cannot enter, confirm or read the rates of Egypt, whichever country the header names', async () => {
      const [gz, eg] = [h.country('GZ'), h.country('EG')];
      const f = await h.login(await h.newUser([[gz, 'finance'], [eg, 'case_worker']]));
      const eFinance = await h.login(await h.newUser([[eg, 'finance']]));
      for (const currency of ['XAU', 'XAG']) await at(h.post('/api/rates', eFinance, { ...gold('2026-11-02', eg), currency, usdPerUnit: currency === 'XAU' ? '80' : '1' }), eg).expect(201);
      const tries = (header: string) => [
        at(h.post('/api/rates', f, gold('2026-11-03', eg)), header),
        at(h.post('/api/rates/confirm-day', f, { date: '2026-11-02', countryId: eg }), header),
        at(h.get(`/api/rates/for?currency=XAU&date=2026-11-02&countryId=${eg}`, f), header),
      ];
      for (const t of tries(gz)) {
        const res = await t;
        expect(code(res)).toEqual([403, 'country_mismatch']);
        expect(res.body.message).toContain('x-country-id');
      }
      for (const t of tries(eg)) expect(code(await t)).toEqual([403, 'permission_denied']);
      expect(await h.admin(`select rate_date::text as d, status from rates where country_id = $1 and rate_date between '2026-11-02' and '2026-11-03'`, [eg]))
        .toEqual([{ d: '2026-11-02', status: 'proposed' }, { d: '2026-11-02', status: 'proposed' }]);
    });

    it('Finance of the country does all three, in either letter case', async () => {
      const gz = h.country('GZ');
      const f = await h.login(await h.newUser([[gz, 'finance']]));
      await at(h.post('/api/rates', f, gold('2026-11-05', gz)), gz.toUpperCase()).expect(201);
      await at(h.post('/api/rates', f, { ...gold('2026-11-05', gz), currency: 'XAG', usdPerUnit: '1' }), gz).expect(201);
      expect((await at(h.post('/api/rates/confirm-day', f, { date: '2026-11-05', countryId: gz.toUpperCase() }), gz).expect(201)).body.confirmed).toBe(2);
      expect((await at(h.get(`/api/rates/for?currency=XAU&date=2026-11-05&countryId=${gz}`, f), gz).expect(200)).body.usdPerUnit).toBe('80.0000000000');
    });

    it('a rate for all countries: Finance of any country, and nobody without the permission', async () => {
      const [gz, eg] = [h.country('GZ'), h.country('EG')];
      const f = await h.login(await h.newUser([[gz, 'finance'], [eg, 'case_worker']]));
      const ils = { rateDate: '2026-11-07', currency: 'ILS', usdPerUnit: '0.27', source: 'manual' };
      expect(code(await at(h.post('/api/rates', f, ils), eg))).toEqual([403, 'permission_denied']);
      await at(h.post('/api/rates', f, ils), gz).expect(201);
      expect((await at(h.post('/api/rates/confirm-day', f, { date: '2026-11-07' }), gz).expect(201)).body.confirmed).toBe(1);
    });

    it('a System Admin reads the rate (the Countries page shows it) and changes nothing; a Country Manager does not read it', async () => {
      const eg = h.country('EG');
      const finance = await h.login(await h.newUser([[eg, 'finance']]));
      const admin = await h.login(await h.newUser([[eg, 'system_admin']]));
      const manager = await h.login(await h.newUser([[eg, 'country_manager']]));
      const egp = (rateDate: string) => ({ rateDate, currency: 'EGP', usdPerUnit: '0.02', source: 'manual' });
      await at(h.post('/api/rates', finance, egp('2026-11-09')), eg).expect(201);
      await at(h.post('/api/rates/confirm-day', finance, { date: '2026-11-09' }), eg).expect(201);
      await at(h.post('/api/rates', finance, egp('2026-11-10')), eg).expect(201);

      const read = `/api/rates/for?currency=EGP&date=2026-11-10&countryId=${eg}`;
      expect((await at(h.get(read, admin), eg).expect(200)).body).toMatchObject({ usdPerUnit: '0.0200000000', rateDate: '2026-11-09' });
      expect(code(await at(h.get(read, manager), eg))).toEqual([403, 'permission_denied']);

      for (const t of [
        h.post('/api/rates', admin, egp('2026-11-11')),
        h.post('/api/rates/fetch', admin, {}),
        h.post('/api/rates/confirm-day', admin, { date: '2026-11-10' }),
        h.get('/api/rates/nisab', admin),
      ]) expect(code(await at(t, eg))).toEqual([403, 'permission_denied']);
      expect(await h.admin(`select rate_date::text as d, status from rates where currency = 'EGP' and rate_date between '2026-11-10' and '2026-11-11'`))
        .toEqual([{ d: '2026-11-10', status: 'proposed' }]);
    });
  });
});
