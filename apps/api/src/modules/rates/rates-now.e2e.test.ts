import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startHarness, type Session } from '../../../test/harness';
import { RATES_FEED, type RatesFeedConfig } from './rates.service';

const KEY = 'sekretAppId123';

/** The button "Get today's prices", and the agreement a changed rate needs while a distribution that uses it is open. */
describe('prices on demand and open distributions', () => {
  let h: Awaited<ReturnType<typeof startHarness>>;
  let feed: RatesFeedConfig;
  let gz: string, eg: string, program: string, finance: Session;
  let day: string; // today (UTC): the feed's day
  let quotes: Record<string, number>;
  let seq = 0;

  const at = <T extends { set(k: string, v: string): T }>(r: T, country = gz) => r.set('x-country-id', country);
  const pull = () => at(h.post('/api/rates/fetch', finance, {}));
  const confirm = (reasons?: Record<string, string>, date = day) => at(h.post('/api/rates/confirm-day', finance, { date, ...(reasons ? { reasons } : {}) }));
  const rows = (currency: string) => h.admin<{ usd: string; status: string; source: string }>(
    `select usd_per_unit::float8::text as usd, status, source from rates where currency = $1 and rate_date = $2 order by created_at`, [currency, day]);
  const shift = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

  async function distribution(o: { country?: string; currency?: string; date?: string; status?: string; collected?: number } = {}): Promise<string> {
    const country = o.country ?? gz;
    const ref = `DST-T-${++seq}`;
    const [loc] = await h.admin<{ id: string }>(`insert into locations (country_id, name, address, map_url) values ($1, $2, 'S1', 'https://maps.google.com/?q=1') returning id`, [country, `Hall ${seq}`]);
    await h.admin(`insert into distributions (country_id, ref_code, program_id, title, status, date, late_until, location_id, fund_rule, currency, recipients_total, recipients_collected)
      values ($1, $2, $3, 'T', $4, $5, $5::date + 5, $6, 'sadaqah_only', $7, 20, $8)`,
      [country, ref, program, o.status ?? 'scheduled', o.date ?? day, loc!.id, o.currency ?? 'ILS', o.collected ?? 0]);
    return ref;
  }

  beforeAll(async () => {
    h = await startHarness();
    gz = h.country('GZ');
    eg = h.country('EG');
    feed = h.app.get<RatesFeedConfig>(RATES_FEED);
    finance = await h.login(await h.newUser([[gz, 'finance']]));
    program = (await h.admin<{ id: string }>(`insert into programs (code, name_ar, name_en) values ('RN', 'y', 'P') returning id`))[0]!.id;
    day = new Date().toISOString().slice(0, 10);
  });
  afterAll(() => h?.stop());

  beforeEach(async () => {
    await h.admin(`alter table rates disable trigger rates_guard`);
    await h.admin(`delete from rates`);
    await h.admin(`alter table rates enable trigger rates_guard`);
    await h.admin(`update distributions set status = 'cancelled' where status = 'scheduled'`);
    quotes = { EGP: 50, ILS: 4, JOD: 0.8, XAU: 0.0005, XAG: 0.04 };
    feed.appId = KEY;
    feed.fetch = (async () => new Response(JSON.stringify({ timestamp: Date.parse(`${day}T05:00:00Z`) / 1000, rates: quotes }), { status: 200 })) as typeof fetch;
  });

  describe('getting the prices', () => {
    it('saves all five as proposed and shows them with what is in use now; nothing is in use until they are confirmed', async () => {
      const res = await pull().expect(201);
      expect(res.body).toMatchObject({ date: day, missing: [] });
      expect(res.body.rates).toHaveLength(5);
      expect(res.body.rates).toContainEqual({ currency: 'ILS', usdPerUnit: '0.2500000000', status: 'proposed', inUse: null });
      expect(res.body.rates).toContainEqual({ currency: 'XAU', usdPerUnit: '64.3014931373', status: 'proposed', inUse: null });
      expect((await at(h.get(`/api/rates/for?currency=ILS&date=${day}`, finance)).expect(200)).body.usdPerUnit).toBeUndefined();
      expect((await confirm().expect(201)).body.confirmed).toBe(5);
      expect(await rows('ILS')).toEqual([{ usd: '0.25', status: 'confirmed', source: 'feed' }]);
    });

    it('pressed again: an unchanged price adds nothing, a changed one is proposed next to the confirmed one still in use', async () => {
      await pull().expect(201);
      await confirm().expect(201);
      await pull().expect(201);
      expect(await rows('ILS')).toHaveLength(1);
      quotes.ILS = 3.9; // a small move
      const res = await pull().expect(201);
      expect(res.body.rates).toContainEqual({ currency: 'ILS', usdPerUnit: '0.2564102564', status: 'proposed', inUse: '0.2500000000' });
      expect(res.body.rates).toContainEqual({ currency: 'EGP', usdPerUnit: '0.0200000000', status: 'confirmed', inUse: '0.0200000000' });
      expect((await at(h.get(`/api/rates/for?currency=ILS&date=${day}`, finance)).expect(200)).body.usdPerUnit).toBe('0.2500000000');
      expect((await confirm().expect(201)).body.confirmed).toBe(1);
      expect((await at(h.get(`/api/rates/for?currency=ILS&date=${day}`, finance)).expect(200)).body.usdPerUnit).toBe('0.2564102564');
    });

    it('a price the service does not send is named', async () => {
      delete quotes.XAG;
      expect((await pull().expect(201)).body.missing).toEqual(['XAG']);
    });

    it.each([
      [401, 'feed_key'], [403, 'feed_key'], [429, 'feed_limit'], [500, 'feed_unavailable'],
    ])('the service answers %i: %s, nothing is saved and the key is not in the answer', async (status, code) => {
      feed.fetch = (async () => new Response(`bad ${KEY}`, { status })) as typeof fetch;
      const res = await pull().expect(422);
      expect(res.body.error).toBe(code);
      expect(JSON.stringify(res.body)).not.toContain(KEY);
      expect(await rows('ILS')).toEqual([]);
    });

    it('no key on the server, and a service that cannot be reached, each say so', async () => {
      feed.fetch = (async () => { throw new Error(`connect https://x?app_id=${KEY}`); }) as typeof fetch;
      const down = await pull().expect(422);
      expect(down.body.error).toBe('feed_unavailable');
      expect(JSON.stringify(down.body)).not.toContain(KEY);
      feed.appId = undefined;
      expect((await pull().expect(422)).body.error).toBe('feed_off');
    });

    it('needs the rates permission', async () => {
      const worker = await h.login(await h.newUser([[gz, 'case_worker']]));
      expect((await at(h.post('/api/rates/fetch', worker, {})).expect(403)).body.error).toBe('permission_denied');
    });
  });

  describe('what the nisab is worked out from', () => {
    const nisab = async (as = finance) => Object.fromEntries((await at(h.get('/api/rates/nisab', as)).expect(200)).body.countries.map((c: { countryId: string; nisab: unknown }) => [c.countryId, c.nisab]));
    const settings = (o: { country?: string; metal?: string; source?: string } = {}) => h.admin(
      `insert into zakat_settings_versions (country_id, gold_nisab_grams, silver_nisab_grams, threshold_metal, price_source, banu_hashim_may_receive, reassess_months, child_rule, reason, reference)
       values ($1, 87.48, 612.36, $2, $3, false, 12, 'follow_guardian', 't', 't')`, [o.country ?? null, o.metal ?? 'gold', o.source ?? 'global']);

    it('settings of one country count there and nowhere else; then the global ones count in the others, with a price only once it is confirmed', async () => {
      const both = await h.login(await h.newUser([[gz, 'finance'], [eg, 'finance']]));
      expect(await nisab(both)).toEqual({ [gz]: null, [eg]: null });
      await settings({ country: gz, metal: 'silver', source: 'local' });
      await pull().expect(201);
      await confirm().expect(201);
      const own = { metal: 'XAG', grams: '612.36', priceSource: 'local', usdPerGram: null }; // its own price only, and there is none
      expect(await nisab(both)).toEqual({ [gz]: own, [eg]: null });
      await settings();
      expect(await nisab(both)).toEqual({ [gz]: own, [eg]: { metal: 'XAU', grams: '87.48', priceSource: 'global', usdPerGram: '64.3014931373' } });
      await h.admin(`alter table rates disable trigger rates_guard`);
      await h.admin(`delete from rates`);
      await h.admin(`alter table rates enable trigger rates_guard`);
      await pull().expect(201);
      expect((await nisab(both))[eg]).toMatchObject({ usdPerGram: null });
      expect(Object.keys(await nisab())).toEqual([gz]); // only the caller's own countries
    });
  });

  it('a price typed in US dollars needs no exchange rate', async () => {
    const res = await at(h.post('/api/rates', finance, { rateDate: day, currency: 'XAU', source: 'manual', metal: { price: '115.2', priceCurrency: 'USD', unit: 'gram', karat: 24 } })).expect(201);
    expect(res.body).toMatchObject({ usdPerUnit: '115.2000000000', status: 'proposed' });
  });

  describe('a changed rate and an open distribution', () => {
    /** Everything confirmed, then a new ILS price waiting. */
    const changeIls = async () => {
      await pull().expect(201);
      await confirm().expect(201);
      quotes.ILS = 3.9;
      await pull().expect(201);
    };

    it('is refused until Finance agrees to exactly the distributions named, and the agreement is in the audit log', async () => {
      await changeIls();
      const ref = await distribution({ collected: 7 });
      const res = await confirm().expect(422);
      expect(res.body).toMatchObject({ error: 'open_distributions', params: { refs: ref, currencies: 'ILS', handovers: '7' } });
      expect((await rows('ILS')).map((r) => r.status)).toEqual(['confirmed', 'proposed']);

      const second = await distribution(); // opened after the first answer: the old agreement does not cover it
      const again = await confirm({ distributions: ref }).expect(422);
      expect(again.body.params.refs).toBe(`${ref}, ${second}`);

      await confirm({ distributions: again.body.params.refs }).expect(201);
      expect((await rows('ILS')).map((r) => r.status)).toEqual(['confirmed', 'confirmed']);
      const log = await h.admin(`select reason from audit_log where action = 'rate_confirm_reason' and context ->> 'key' = 'distributions'`);
      expect(log).toEqual([{ reason: `${ref}, ${second}` }]);
    });

    it('also names a distribution of a country this Finance user does not work in, because the rate is for all', async () => {
      const ref = await distribution({ country: eg, currency: 'EGP' });
      await pull().expect(201);
      await confirm().expect(201);
      quotes.EGP = 51;
      await pull().expect(201);
      expect((await confirm().expect(422)).body.params.refs).toBe(ref);
    });

    it('the first rate ever changes nothing, so it asks nothing', async () => {
      await distribution();
      await pull().expect(201);
      await confirm().expect(201);
    });

    it('asks nothing for another currency, a closed one, one not started, or one of an earlier day (it keeps the rate of its own day)', async () => {
      await changeIls();
      await distribution({ currency: 'EGP' });
      await distribution({ status: 'closed' });
      await distribution({ status: 'pending' });
      await distribution({ date: shift(day, 3) });
      await distribution({ date: shift(day, -2) });
      await confirm().expect(201);
    });

    it('a rate entered by hand asks too; one that only corrects a day already followed by a newer rate asks only about that day', async () => {
      await pull().expect(201);
      await confirm().expect(201);
      const today = await distribution();
      const old = shift(day, -2);
      const enter = (rateDate: string, usdPerUnit: string) => at(h.post('/api/rates', finance, { rateDate, currency: 'ILS', usdPerUnit, source: 'manual' }));
      await enter(old, '0.24').expect(201);
      await confirm(undefined, old).expect(201); // today's distribution uses today's rate
      await enter(day, '0.26').expect(201);
      expect((await confirm().expect(422)).body.params.refs).toBe(today);
    });
  });
});
