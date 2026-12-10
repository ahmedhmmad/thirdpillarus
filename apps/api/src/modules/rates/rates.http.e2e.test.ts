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
});
