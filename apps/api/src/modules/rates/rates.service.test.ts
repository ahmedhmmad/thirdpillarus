import 'reflect-metadata';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { sql } from 'kysely';
import { startTestDb, type TestDb } from '@bms/test-db';
import { bindDb, type RequestCtx } from '../../platform/tx';
import { createDb } from '../../platform/db';
import { RateCheckError, RatesService, type RateAlerts } from './rates.service';

class FakeAlerts implements RateAlerts {
  calls: { currency: string; date: string; rateDate: string }[] = [];
  staleRate(_ctx: RequestCtx, a: { currency: string; date: string; rateDate: string }): void {
    this.calls.push(a);
  }
}

describe('RatesService', () => {
  let db: TestDb;
  let eg: string, gz: string;
  let alerts: FakeAlerts;
  let apiDb: ReturnType<typeof createDb>;
  let svc: RatesService;
  const U = 'cccccccc-0000-0000-0000-000000000001';
  const ctxFor = (...countryIds: string[]): RequestCtx => ({ userId: U, countryIds, requestId: 'r' });
  let day = 0;
  const nextDay = () => `2030-01-${String(++day).padStart(2, '0')}`; // isolated dates per test

  const admin = async <T extends pg.QueryResultRow>(text: string, params: unknown[] = []) => {
    const c = new pg.Client({ connectionString: db.url });
    await c.connect();
    try {
      return (await c.query<T>(text, params)).rows;
    } finally {
      await c.end();
    }
  };

  beforeAll(async () => {
    db = await startTestDb();
    await db.migrate();
    const c = await admin<{ id: string; code: string }>(`select id, code from countries where code in ('GZ','EG')`);
    eg = c.find((r) => r.code === 'EG')!.id;
    gz = c.find((r) => r.code === 'GZ')!.id;
    apiDb = createDb({ url: db.url, role: 'app_api', max: 2 });
    bindDb(apiDb);
    alerts = new FakeAlerts();
    svc = new RatesService(alerts);
  });
  afterAll(async () => {
    await apiDb.destroy();
    await db.stop();
  });

  const gold = (date: string, usdPerGram: string, extra: object = {}) =>
    svc.enter(ctxFor(eg), { rateDate: date, currency: 'XAU', usdPerUnit: usdPerGram, source: 'manual', ...extra });
  const silver = (date: string, usdPerGram: string) =>
    svc.enter(ctxFor(eg), { rateDate: date, currency: 'XAG', usdPerUnit: usdPerGram, source: 'manual' });

  it('confirmDay refuses when only gold is present', async () => {
    const d = nextDay();
    await gold(d, '80');
    await expect(svc.confirmDay(ctxFor(eg), d, null, {})).rejects.toThrow(/silver/i);
  });

  it('ratio 25 is blocked, ratio 120 warns, ratio 80 passes', async () => {
    let d = nextDay();
    await gold(d, '100');
    await silver(d, '4'); // ratio 25
    await expect(svc.confirmDay(ctxFor(eg), d, null, { ratio: 'because' })).rejects.toThrow(/ratio/i);

    d = nextDay();
    await gold(d, '120');
    await silver(d, '1'); // ratio 120: needs an acknowledged reason
    await expect(svc.confirmDay(ctxFor(eg), d, null, {})).rejects.toThrow(/ratio/i);
    await svc.confirmDay(ctxFor(eg), d, null, { ratio: 'market dislocation' });
    expect((await svc.rateFor(ctxFor(eg), 'XAU', d))?.usdPerUnit).toBe('120.0000000000');

    d = nextDay();
    await gold(d, '120');
    await silver(d, '1.5'); // ratio 80 (silver moved 50% vs the previous day: acknowledged)
    await svc.confirmDay(ctxFor(eg), d, null, { XAG: 'market move' });
  });

  it('ratio band: 105 passes without a reason, 112 needs one', async () => {
    const ack = { XAU: 'move', XAG: 'move' }; // day-over-day acknowledgements only
    let d = nextDay();
    await gold(d, '105');
    await silver(d, '1'); // ratio 105
    await svc.confirmDay(ctxFor(eg), d, null, ack);
    d = nextDay();
    await gold(d, '112');
    await silver(d, '1'); // ratio 112
    await expect(svc.confirmDay(ctxFor(eg), d, null, ack)).rejects.toThrow(/ratio/i);
    await svc.confirmDay(ctxFor(eg), d, null, { ...ack, ratio: 'unusual market' });
  });

  it('an FX-only day (no metals) confirms', async () => {
    const d = nextDay();
    await svc.enter(ctxFor(eg), { rateDate: d, currency: 'ILS', usdPerUnit: '0.2700000000', source: 'manual' });
    await svc.confirmDay(ctxFor(eg), d, null, { ILS: 'n/a' });
    expect((await svc.rateFor(ctxFor(eg), 'ILS', d))?.usdPerUnit).toBe('0.2700000000');
  });

  it('rateFor takes the latest date across scopes; local wins only on the same date', async () => {
    const d1 = nextDay();
    const d2 = nextDay();
    const mk = async (d: string, country: string | null, usd: string, ack: Record<string, string>) => {
      await svc.enter(ctxFor(eg), { rateDate: d, currency: 'XAU', countryId: country, usdPerUnit: usd, source: 'manual' });
      await svc.enter(ctxFor(eg), { rateDate: d, currency: 'XAG', countryId: country, usdPerUnit: '1', source: 'manual' });
      await svc.confirmDay(ctxFor(eg), d, country, { ...ack, ratio: 'x' });
    };
    await mk(d1, eg, '60', { XAU: 'a', XAG: 'a' });
    await mk(d2, null, '70', { XAU: 'a', XAG: 'a' });
    expect((await svc.rateFor(ctxFor(eg), 'XAU', d2, eg))?.usdPerUnit).toBe('70.0000000000'); // newer global beats older local
    await mk(d2, eg, '65', { XAU: 'a', XAG: 'a' });
    expect((await svc.rateFor(ctxFor(eg), 'XAU', d2, eg))?.usdPerUnit).toBe('65.0000000000'); // same date: local wins
    expect((await svc.rateFor(ctxFor(eg), 'XAU', d2))?.usdPerUnit).toBe('70.0000000000');
  });

  it('a failing stale alert does not fail rateFor', async () => {
    const failing = new RatesService({ staleRate: () => Promise.reject(new Error('mail down')) });
    const d = nextDay();
    await svc.enter(ctxFor(eg), { rateDate: d, currency: 'USD', usdPerUnit: '1', source: 'manual' });
    await svc.confirmDay(ctxFor(eg), d, null, {});
    const r = await failing.rateFor(ctxFor(eg), 'USD', '2031-01-01');
    expect(r?.stale).toBe(true);
  });

  it('invalid calendar dates and zero-rounding metal quotes are 422 validation errors', async () => {
    await expect(svc.enter(ctxFor(eg), { rateDate: '2026-02-30', currency: 'EGP', usdPerUnit: '0.02', source: 'manual' })).rejects.toBeInstanceOf(RateCheckError);
    await expect(svc.confirmDay(ctxFor(eg), '2026-13-01', null, {})).rejects.toBeInstanceOf(RateCheckError);
    await expect(svc.rateFor(ctxFor(eg), 'USD', '2026-02-30')).rejects.toBeInstanceOf(RateCheckError);
    await expect(
      svc.enter(ctxFor(eg), { rateDate: nextDay(), currency: 'XAU', source: 'manual', metal: { price: '0.00000000001', priceCurrency: 'USD', unit: 'gram', karat: 24 } }),
    ).rejects.toBeInstanceOf(RateCheckError);
  });

  it('metal outside the plausible range is blocked, country settings override defaults', async () => {
    let d = nextDay();
    await gold(d, '600');
    await silver(d, '8');
    await expect(svc.confirmDay(ctxFor(eg), d, null, {})).rejects.toThrow(/range/i);
    await admin(`update countries set settings = '{"rates":{"gold":{"min":"20","max":"700"}}}' where id = $1`, [eg]);
    d = nextDay();
    await svc.enter(ctxFor(eg), { rateDate: d, currency: 'XAU', countryId: eg, usdPerUnit: '600', source: 'manual' });
    await svc.enter(ctxFor(eg), { rateDate: d, currency: 'XAG', countryId: eg, usdPerUnit: '8', source: 'manual' });
    await svc.confirmDay(ctxFor(eg), d, eg, { XAU: 'a', XAG: 'a' });
  });

  it('>10% change without reason is refused; with reason passes', async () => {
    const d1 = nextDay();
    await svc.enter(ctxFor(eg), { rateDate: d1, currency: 'EGP', usdPerUnit: '0.0200000000', source: 'manual' });
    await svc.confirmDay(ctxFor(eg), d1, null, {});
    const d2 = nextDay();
    await svc.enter(ctxFor(eg), { rateDate: d2, currency: 'EGP', usdPerUnit: '0.0250000000', source: 'manual' });
    await expect(svc.confirmDay(ctxFor(eg), d2, null, {})).rejects.toThrow(/10%/);
    await svc.confirmDay(ctxFor(eg), d2, null, { EGP: 'devaluation' });
    expect((await svc.rateFor(ctxFor(eg), 'EGP', d2))?.usdPerUnit).toBe('0.0250000000');
    const logged = await admin(`select reason from audit_log where kind = 'business' and reason = 'devaluation'`);
    expect(logged).toHaveLength(1);
  });

  // Fixed dates outside nextDay()'s month. The country settings an earlier test gave EG do not apply to the global scope.
  const refusalOf = async (p: Promise<unknown>) => {
    const e = await p.then(() => null, (x: unknown) => x);
    expect(e).toBeInstanceOf(RateCheckError);
    return (e as RateCheckError).getResponse();
  };

  it('>10% refusal carries the currency, percent and date', async () => {
    const d1 = '2032-01-01';
    await svc.enter(ctxFor(eg), { rateDate: d1, currency: 'TRY', usdPerUnit: '0.0400000000', source: 'manual' });
    await svc.confirmDay(ctxFor(eg), d1, null, {});
    await svc.enter(ctxFor(eg), { rateDate: '2032-01-02', currency: 'TRY', usdPerUnit: '0.0500000000', source: 'manual' });
    expect(await refusalOf(svc.confirmDay(ctxFor(eg), '2032-01-02', null, {})))
      .toMatchObject({ error: 'large_change', params: { currency: 'TRY', percent: '25.0', since: d1 } });
  });

  it('the other refusals carry their params', async () => {
    const day32 = async (d: string, xau: string, xag: string | null) => {
      await gold(d, xau);
      if (xag) await silver(d, xag);
      return refusalOf(svc.confirmDay(ctxFor(eg), d, null, {}));
    };
    expect(await day32('2032-01-03', '120', '1')).toMatchObject({ error: 'ratio_warning', params: { ratio: '120.0' } });
    expect(await day32('2032-01-04', '100', '4')).toMatchObject({ error: 'ratio_blocked', params: { ratio: '25.0' } });
    expect(await day32('2032-01-05', '600', '8')).toMatchObject({ error: 'out_of_range', params: { currency: 'XAU', value: '600', min: '20', max: '500' } });
    expect(await day32('2032-01-06', '80', null)).toMatchObject({ error: 'metal_missing', params: { currency: 'XAG' } });
    // Not rounded to 0.20, which would read as inside the range.
    expect(await day32('2032-01-07', '80', '0.195')).toMatchObject({ error: 'out_of_range', params: { currency: 'XAG', value: '0.195', min: '0.2', max: '10' } });
    expect(await refusalOf(svc.enter(ctxFor(eg), { rateDate: '2032-01-08', currency: 'XAU', source: 'manual', metal: { price: '100', priceCurrency: 'KWD', unit: 'gram', karat: 24 } })))
      .toMatchObject({ error: 'missing_fx', params: { currency: 'KWD' } });
  });

  it('confirmDay answers how many rates it confirmed', async () => {
    const d = '2032-01-10';
    expect(await svc.confirmDay(ctxFor(eg), d, null, {})).toBe(0);
    await svc.enter(ctxFor(eg), { rateDate: d, currency: 'GBP', usdPerUnit: '1.2500000000', source: 'manual' });
    expect(await svc.confirmDay(ctxFor(eg), d, null, {})).toBe(1);
    expect(await svc.confirmDay(ctxFor(eg), d, null, {})).toBe(0);
    await svc.enter(ctxFor(eg), { rateDate: d, currency: 'XAU', countryId: eg, usdPerUnit: '80', source: 'manual' });
    expect(await svc.confirmDay(ctxFor(eg), d, null, {})).toBe(0); // only the country price is waiting
  });

  it('second entry for same date/currency is stored with supersedes_id, original row unchanged', async () => {
    const d = nextDay();
    const a = await svc.enter(ctxFor(eg), { rateDate: d, currency: 'ILS', usdPerUnit: '0.2700000000', source: 'manual' });
    const b = await svc.enter(ctxFor(eg), { rateDate: d, currency: 'ILS', usdPerUnit: '0.2750000000', source: 'manual', reason: 'typo' });
    expect(b.supersedesId).toBe(a.id);
    const rows = await admin(`select id, usd_per_unit, supersedes_id, status from rates where rate_date = $1 and currency = 'ILS'`, [d]);
    expect(rows).toHaveLength(2);
    const orig = rows.find((r) => r.id === a.id)!;
    expect(orig).toMatchObject({ usd_per_unit: '0.2700000000', supersedes_id: null, status: 'proposed' });
  });

  it('rateFor returns the latest confirmed on or before date, using the correction', async () => {
    const d = nextDay();
    await svc.enter(ctxFor(eg), { rateDate: d, currency: 'JOD', usdPerUnit: '1.4000000000', source: 'manual' });
    await svc.confirmDay(ctxFor(eg), d, null, {});
    await svc.enter(ctxFor(eg), { rateDate: d, currency: 'JOD', usdPerUnit: '1.4100000000', source: 'manual', reason: 'fix' });
    // correction still proposed: the confirmed original is used
    expect((await svc.rateFor(ctxFor(eg), 'JOD', d))?.usdPerUnit).toBe('1.4000000000');
    await svc.confirmDay(ctxFor(eg), d, null, {});
    const r = await svc.rateFor(ctxFor(eg), 'JOD', d);
    expect(r?.usdPerUnit).toBe('1.4100000000');
    const later = await svc.rateFor(ctxFor(eg), 'JOD', `${d.slice(0, 8)}${String(Number(d.slice(8)) + 1).padStart(2, '0')}`);
    expect(later?.usdPerUnit).toBe('1.4100000000');
    expect(await svc.rateFor(ctxFor(eg), 'JOD', '2000-01-01')).toBeNull();
  });

  it('app_api cannot UPDATE or DELETE rates, and cannot call app.confirm_rate', async () => {
    const d = nextDay();
    const r = await svc.enter(ctxFor(eg), { rateDate: d, currency: 'EGP', usdPerUnit: '0.0200000000', source: 'manual' });
    const api = db.asRole('app_api', [eg]);
    await expect(sql`update rates set usd_per_unit = 1 where id = ${r.id}`.execute(api)).rejects.toThrow(/permission denied/);
    await expect(sql`delete from rates where id = ${r.id}`.execute(api)).rejects.toThrow(/permission denied/);
    await expect(sql`select app.confirm_rate(${r.id}::uuid)`.execute(api)).rejects.toThrow(/permission denied/);
    await expect(admin(`update rates set usd_per_unit = 1 where id = $1`, [r.id])).rejects.toThrow(/immutable|permission/);
  });

  it('the database refuses a one-metal day even when app.confirm_day is called directly', async () => {
    const d = nextDay();
    await gold(d, '80');
    const api = db.asRole('app_api', [eg], U);
    await expect(sql`select app.confirm_day(${d}::date, null, '{}'::jsonb)`.execute(api)).rejects.toThrow(/silver/i);
    const st = await admin<{ status: string }>(`select status from rates where rate_date = $1`, [d]);
    expect(st.map((x) => x.status)).toEqual(['proposed']);
  });

  it('the database requires a reason for a >10% move and audits it, even when called directly', async () => {
    const d1 = nextDay();
    await svc.enter(ctxFor(eg), { rateDate: d1, currency: 'SAR', usdPerUnit: '0.2600000000', source: 'manual' });
    await svc.confirmDay(ctxFor(eg), d1, null, {});
    const d2 = nextDay();
    await svc.enter(ctxFor(eg), { rateDate: d2, currency: 'SAR', usdPerUnit: '0.3000000000', source: 'manual' });
    const api = db.asRole('app_api', [eg], U);
    await expect(sql`select app.confirm_day(${d2}::date, null, '{}'::jsonb)`.execute(api)).rejects.toThrow(/10%/);
    await sql`select app.confirm_day(${d2}::date, null, '{"SAR":"direct call reason"}'::jsonb)`.execute(api);
    const logged = await admin(`select 1 from audit_log where kind = 'business' and reason = 'direct call reason'`);
    expect(logged).toHaveLength(1);
  });

  it('confirm_day refuses a country the caller has no access to', async () => {
    const d = nextDay();
    await svc.enter(ctxFor(eg), { rateDate: d, currency: 'XAU', countryId: eg, usdPerUnit: '75', source: 'manual' });
    const api = db.asRole('app_api', [gz], U);
    await expect(sql`select app.confirm_day(${d}::date, ${eg}::uuid, '{}'::jsonb)`.execute(api)).rejects.toThrow(/permission|forbidden/);
  });

  it('rateFor flags stale when the rate is more than 3 days old and alerts Finance', async () => {
    const d = nextDay();
    await svc.enter(ctxFor(eg), { rateDate: d, currency: 'USD', usdPerUnit: '1.0000000000', source: 'manual' });
    await svc.confirmDay(ctxFor(eg), d, null, {});
    const fresh = await svc.rateFor(ctxFor(eg), 'USD', d);
    expect(fresh?.stale).toBe(false);
    expect(alerts.calls).toHaveLength(0);
    const later = await sql<{ d: string }>`select (${d}::date + 4)::text as d`.execute(db.asRole('app_api'));
    const stale = await svc.rateFor(ctxFor(eg), 'USD', later.rows[0]!.d);
    expect(stale?.stale).toBe(true);
    expect(alerts.calls).toEqual([{ currency: 'USD', date: later.rows[0]!.d, rateDate: d }]);
  });

  it('a local metal price for EG is visible to EG staff only; a global rate is visible to all', async () => {
    const d = nextDay();
    await svc.enter(ctxFor(eg), { rateDate: d, currency: 'XAU', countryId: eg, usdPerUnit: '75', source: 'manual' });
    await svc.enter(ctxFor(gz), { rateDate: d, currency: 'XAG', usdPerUnit: '1', source: 'manual' });
    // GZ staff may not insert an EG-scoped row
    await expect(
      svc.enter(ctxFor(gz), { rateDate: d, currency: 'XAG', countryId: eg, usdPerUnit: '1', source: 'manual' }),
    ).rejects.toThrow();
    const count = async (ctx: RequestCtx, country: string | null) =>
      (await svc.list(ctx, d)).filter((r) => r.countryId === country).length;
    expect(await count(ctxFor(eg), eg)).toBe(1);
    expect(await count(ctxFor(gz), eg)).toBe(0);
    expect(await count(ctxFor(eg), null)).toBe(1);
    expect(await count(ctxFor(gz), null)).toBe(1);
  });
});
