import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { startTestDb, type TestDb } from '@bms/test-db';
import { REPORT_REFRESH_QUEUE } from '@bms/shared';
import type { PgBoss } from 'pg-boss';
import { createBoss, startBoss } from '../boss';
import { runPendingRateSweep, sweepPendingRates } from './pending-rate-sweep';

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

describe('pending-rate sweep job', () => {
  let tdb: TestDb;
  let boss: PgBoss;
  let db: ReturnType<TestDb['asRole']>;
  let gz: string, hh: string, p: string, program: string;
  const LOGGER = '00000000-0000-0000-0000-0000000000a1';

  /** Superuser statement (RLS bypassed, triggers apply), app.user_id set when `user` is given. */
  const admin = async <T extends pg.QueryResultRow = Row>(text: string, params: unknown[] = [], user?: string) => {
    const c = new pg.Client({ connectionString: tdb.url });
    await c.connect();
    try {
      if (user) await c.query(`select set_config('app.user_id', $1, false)`, [user]);
      return (await c.query<T>(text, params)).rows;
    } finally {
      await c.end();
    }
  };
  /** An ILS sadaqah event saved without a rate (pending_rate), as the API saves one when no rate is confirmed. */
  const pendingIls = async (date: string, amountMinor = 10000) =>
    (await admin(
      `insert into assistance_events (country_id, household_id, person_id, collected_by_person_id, program_id, type, method, amount_minor, currency,
         fund, funding_source, event_date, flag_pending_rate)
       values ($1,$2,$3,$3,$4,'food_parcel','cash',$5,'ILS','sadaqah','pool',$6,true) returning id`,
      [gz, hh, p, program, amountMinor, date], LOGGER))[0]!.id as string;
  const ev = async (id: string) =>
    (await admin(`select flag_pending_rate, rate_id, usd_per_unit::text as usd_per_unit, usd_amount_minor::text as usd from assistance_events where id = $1`, [id]))[0]!;

  beforeAll(async () => {
    tdb = await startTestDb();
    await tdb.migrate();
    db = tdb.asRole('app_worker');
    boss = createBoss(tdb.url);
    await startBoss(boss, tdb.url);
    gz = (await admin(`select id from countries where code = 'GZ'`))[0]!.id;
    hh = (await admin(`insert into households (country_id, status, intake_source, preferred_language) values ($1,'active','staff','ar') returning id`, [gz]))[0]!.id;
    p = (await admin(`insert into persons (country_id, household_id, role_in_household, name_en) values ($1,$2,'head','P') returning id`, [gz, hh]))[0]!.id;
    program = (await admin(`insert into programs (code, name_ar, name_en) values ('FOOD','f','Food') returning id`))[0]!.id;
  });
  afterAll(async () => {
    await boss?.stop({ graceful: false });
    await tdb?.stop();
  });

  it('sets the USD value of the events a confirmed rate now covers, exactly once', async () => {
    const dec3 = await pendingIls('2026-12-03');
    const dec5 = await pendingIls('2026-12-05', 12345);
    // nothing to resolve yet: no confirmed ILS rate
    expect(await sweepPendingRates({ db }, { currency: 'ILS' })).toBe(0);

    const rate = (await admin(`insert into rates (rate_date, currency, usd_per_unit, source, status) values ('2026-12-04','ILS',0.27,'manual','confirmed') returning id`))[0]!.id;
    expect(await sweepPendingRates({ db }, { currency: 'ILS' })).toBe(1);
    expect(await ev(dec3)).toEqual({ flag_pending_rate: true, rate_id: null, usd_per_unit: null, usd: null });
    // 123.45 ILS x 0.27 = 33.3315 USD -> 3333 cents
    expect(await ev(dec5)).toEqual({ flag_pending_rate: false, rate_id: rate, usd_per_unit: '0.2700000000', usd: '3333' });
    const res = await admin(`select flag, reason, usd_amount_minor::text as usd, rate_id, resolved_by from event_resolutions where event_id = $1`, [dec5]);
    expect(res).toEqual([{ flag: 'pending_rate', reason: 'rate confirmed', usd: '3333', rate_id: rate, resolved_by: null }]);

    // a later rate changes nothing already set; the sweep is idempotent
    await admin(`insert into rates (rate_date, currency, usd_per_unit, source, status) values ('2026-12-05','ILS',0.5,'manual','confirmed')`);
    expect(await sweepPendingRates({ db }, { currency: 'ILS' })).toBe(0);
    expect((await ev(dec5)).usd).toBe('3333');
    expect(await admin(`select 1 from event_resolutions where event_id = $1`, [dec5])).toHaveLength(1);
  });

  it('marks the snapshots dirty and queues one refresh when a sweep resolves events, and does neither when it resolves none', async () => {
    const dirty = async () => (await admin(`select dirty_at from report_refresh_state`))[0]!.dirty_at;
    const queued = async () => (await admin(`select singleton_key from pgboss.job where name = $1 and state = 'created'`, [REPORT_REFRESH_QUEUE])).map((r) => r.singleton_key);
    await admin(`update report_refresh_state set dirty_at = null`);
    await admin(`delete from pgboss.job where name = $1`, [REPORT_REFRESH_QUEUE]);
    // nothing pending in USD: a sweep that resolves nothing
    expect(await runPendingRateSweep({ db }, boss, { currency: 'USD' })).toBe(0);
    expect(await dirty()).toBeNull();
    expect(await queued()).toEqual([]);

    const e = await pendingIls('2026-12-20');
    await admin(`insert into rates (rate_date, currency, usd_per_unit, source, status) values ('2026-12-19','ILS',0.3,'manual','confirmed')`);
    expect(await runPendingRateSweep({ db }, boss, { currency: 'ILS' })).toBe(1);
    expect((await ev(e)).flag_pending_rate).toBe(false);
    expect(await dirty()).not.toBeNull();
    expect(await queued()).toEqual(['all']);
  });
});
