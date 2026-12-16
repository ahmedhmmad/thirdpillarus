import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import pg from 'pg';
import { startTestDb, type TestDb } from '@bms/test-db';
import { REPORT_REFRESH_QUEUE, todayIn } from '@bms/shared';
import type { PgBoss } from 'pg-boss';
import { createBoss, startBoss } from '../boss';
import { markDirtyAndRefreshWorker, runReportRefresh } from './report-refresh';

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

describe('report refresh job', () => {
  let tdb: TestDb;
  let boss: PgBoss;
  let db: ReturnType<TestDb['asRole']>;
  const U = '00000000-0000-0000-0000-0000000000a1';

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
  const country = async (code: string) => (await admin(`select id from countries where code = $1`, [code]))[0]!.id as string;
  const snaps = (code: string, kind?: string) =>
    admin(`select s.period_kind, s.period_from::text as period_from, s.period_to::text as period_to, s.figures from report_snapshots s join countries c on c.id = s.country_id
           where c.code = $1 ${kind ? `and s.period_kind = '${kind}'` : ''} order by s.version desc`, [code]);
  const jobs = () => admin(`select singleton_key, data, state from pgboss.job where name = $1 and state in ('created','active')`, [REPORT_REFRESH_QUEUE]);
  const state = async () => (await admin(`select dirty_at, last_started_at, last_finished_at, last_error from report_refresh_state`))[0]!;

  beforeAll(async () => {
    tdb = await startTestDb();
    await tdb.migrate();
    boss = createBoss(tdb.url);
    await startBoss(boss, tdb.url);
    db = tdb.asRole('app_worker');
    await admin(`insert into countries (code, name_ar, name_en, currency, phone_code, time_zone) values ('SA','س','Saudi','USD','+966','Asia/Riyadh')`);
    await admin(`insert into users (id, email, name_en) values ($1, 'u1@example.org', 'Staff One')`, [U]);
  });
  afterAll(async () => {
    await boss?.stop({ graceful: false });
    await tdb?.stop();
  });
  beforeEach(async () => {
    await admin(`delete from pgboss.job where name = $1`, [REPORT_REFRESH_QUEUE]);
    await admin(`delete from report_snapshots`);
    await admin(`update report_refresh_state set dirty_at = null, last_started_at = null, last_finished_at = null, last_error = null`);
  });

  it('writes the four standard rows for every country', async () => {
    const r = await runReportRefresh(db, boss, new Date('2026-12-10T12:00:00Z'));
    expect(r).toMatchObject({ countries: 4, again: false });
    expect(await admin(`select count(*)::int as n from report_snapshots`)).toEqual([{ n: 16 }]);
    expect((await snaps('EG')).map((s) => s.period_kind).sort()).toEqual(['d30', 'month', 'quarter', 'year']);
    expect((await snaps('SA')).map((s) => s.period_kind).sort()).toEqual(['d30', 'month', 'quarter', 'year']);
    const st = await state();
    expect(st.last_error).toBeNull();
    expect(st.last_finished_at).not.toBeNull();
  });

  it("uses each country's local date: Cairo's month starts 2026-11-01 at 22:30Z on 31 Oct", async () => {
    await runReportRefresh(db, boss, new Date('2026-10-31T22:30:00Z'));
    const m = (await snaps('EG', 'month'))[0]!;
    expect(m.period_from).toBe('2026-11-01');
    expect(m.period_to).toBe('2026-11-01');
  });

  it('a country already in the new year by its own clock gets that year', async () => {
    await runReportRefresh(db, boss, new Date('2026-12-31T21:30:00Z'));
    expect((await snaps('EG', 'year'))[0]!.period_from).toBe('2026-01-01');
    expect((await snaps('SA', 'year'))[0]!.period_from).toBe('2027-01-01');
  });

  it('a failing country sets last_error and the others are still refreshed', async () => {
    await admin(`update countries set time_zone = 'Not/AZone' where code = 'GZ'`);
    try {
      const logs: string[] = [];
      const spy = vi.spyOn(console, 'log').mockImplementation((m: string) => void logs.push(String(m)));
      try {
        await runReportRefresh(db, boss, new Date('2026-12-10T12:00:00Z'));
      } finally {
        spy.mockRestore();
      }
      expect(await snaps('GZ')).toHaveLength(0);
      expect(await snaps('EG')).toHaveLength(4);
      expect(await snaps('SA')).toHaveLength(4);
      const st = await state();
      expect(st.last_error).toBeTruthy();
      expect(st.last_finished_at).not.toBeNull();
      const line = JSON.parse(logs.find((l) => l.includes('"reporting.refresh"'))!);
      expect(line).toMatchObject({ event: 'reporting.refresh', ok: false });
      expect(line.alert).toBeUndefined();
    } finally {
      await admin(`update countries set time_zone = 'Asia/Gaza' where code = 'GZ'`);
    }
  });

  it('logs one JSON line with counts and timing, no names or figures', async () => {
    const logs: string[] = [];
    const spy = vi.spyOn(console, 'log').mockImplementation((m: string) => void logs.push(String(m)));
    try {
      await runReportRefresh(db, boss, new Date('2026-12-10T12:00:00Z'));
    } finally {
      spy.mockRestore();
    }
    const line = JSON.parse(logs.find((l) => l.includes('"reporting.refresh"'))!);
    expect(Object.keys(line).sort()).toEqual(['countries', 'event', 'ms', 'ok']);
    expect(line).toMatchObject({ event: 'reporting.refresh', countries: 4, ok: true });
  });

  it('lost update: a change marked while a run is going is refreshed by a follow-up job', async () => {
    const eg = await country('EG');
    const gz = await country('GZ');
    const now = new Date();
    const today = todayIn('Africa/Cairo', now);
    const hh = (await admin(`insert into households (country_id, status, intake_source, preferred_language) values ($1,'active','staff','ar') returning id`, [eg]))[0]!.id;
    const p = (await admin(`insert into persons (country_id, household_id, role_in_household, name_en) values ($1,$2,'head','P') returning id`, [eg, hh]))[0]!.id;
    const program = (await admin(`insert into programs (code, name_ar, name_en) values ('FOOD','f','Food') returning id`))[0]!.id;
    const events = async () => Number((await snaps('EG', 'month'))[0]!.figures.period.assistance.events);

    // hold GZ's refresh lock so the run stalls after Cairo (countries are processed in code order: EG, GZ, SA, WB)
    const blocker = new pg.Client({ connectionString: tdb.url });
    await blocker.connect();
    await blocker.query('begin');
    await blocker.query(`select pg_advisory_xact_lock(hashtext('report_refresh:' || $1::text))`, [gz]);
    const running = runReportRefresh(db, boss, now);
    for (let i = 0; i < 100 && (await snaps('EG')).length < 4; i++) await new Promise((r) => setTimeout(r, 100));
    expect(await events()).toBe(0);

    // the distribution close: a new figure, marked dirty with a refresh job
    await admin(
      `insert into assistance_events (country_id, household_id, person_id, collected_by_person_id, program_id, type, method, amount_minor, currency, fund, funding_source, event_date, usd_per_unit, usd_amount_minor)
       values ($1,$2,$3,$3,$4,'food_parcel','cash',10000,'USD','sadaqah','pool',$5,1,10000)`, [eg, hh, p, program, today], U);
    await markDirtyAndRefreshWorker(tdb.asRole('app_worker'), boss); // its own connection: the test pool holds one, busy with the run
    await blocker.query('commit');
    await blocker.end();

    const r = await running;
    expect(r.again).toBe(true);
    expect(await events()).toBe(0); // this run's Cairo rows predate the change
    expect(await jobs()).toEqual([expect.objectContaining({ singleton_key: 'all', data: {} })]);

    // the follow-up run includes it, and nothing more is needed
    expect(await runReportRefresh(db, boss, now)).toMatchObject({ again: false });
    expect(await events()).toBe(1);
  });

  it('markDirtyAndRefreshWorker marks dirty and queues one job even when called twice', async () => {
    await markDirtyAndRefreshWorker(db, boss);
    await markDirtyAndRefreshWorker(db, boss);
    expect((await state()).dirty_at).not.toBeNull();
    expect(await jobs()).toHaveLength(1);
  });
});
