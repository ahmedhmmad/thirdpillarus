import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { startTestDb, type TestDb } from '@bms/test-db';
import { runScheduleNightly } from './schedule-nightly';

describe('distribution schedule nightly', () => {
  let tdb: TestDb;
  let gz: string, loc: string;
  const admin = async (text: string, params: unknown[] = []) => {
    const c = new pg.Client({ connectionString: tdb.url });
    await c.connect();
    try { return (await c.query(text, params)).rows; } finally { await c.end(); }
  };
  const program = async (code: string, set = '') => {
    const p = (await admin(`insert into programs (code, name_ar, name_en) values ($1, 'كفالة', 'Orphan Sponsorship') returning id`, [code]))[0].id as string;
    await admin(`insert into program_countries (program_id, country_id, amount_minor, currency) values ($1,$2,5000,'USD')`, [p, gz]);
    if (set) await admin(`update program_countries set ${set} where program_id = $1`, [p]);
    return p;
  };
  const schedule = (p: string, cols = '', vals = '') => admin(`insert into distribution_schedules (program_id, country_id, location_id, fund_rule${cols}) values ($1,$2,$3,'zakat_and_sadaqah'${vals})`, [p, gz, loc]);
  const run = (at: string) => runScheduleNightly(tdb.asRole('app_worker'), () => undefined, new Date(at));
  const made = async (p: string) => (await admin(`select title, to_char(date, 'YYYY-MM-DD') as date, status from distributions where program_id = $1 order by date`, [p]));

  beforeAll(async () => {
    tdb = await startTestDb();
    await tdb.migrate();
    gz = (await admin(`select id from countries where code = 'GZ'`))[0].id;
    loc = (await admin(`insert into locations (country_id, name, address, map_url) values ($1,'Hall','S1','https://maps.google.com/?q=1') returning id`, [gz]))[0].id;
  });
  afterAll(() => tdb?.stop());

  it('creates what is due 7 days ahead, once, named for its month; day 31 is the last day of a short month', async () => {
    const p = await program('orph', `frequency = 'quarterly'`);
    await schedule(p, ', first_month, day', ', 2, 31');
    expect(await run('2031-02-20T01:00:00Z')).toEqual({ schedules: 1, created: 0, blocked: 0 });
    expect(await run('2031-02-21T01:00:00Z')).toEqual({ schedules: 1, created: 1, blocked: 0 });
    expect(await run('2031-02-22T01:00:00Z')).toEqual({ schedules: 1, created: 0, blocked: 0 });
    expect(await made(p)).toEqual([{ title: 'Orphan Sponsorship – February 2031', date: '2031-02-28', status: 'pending' }]);
    // nights were missed: the next one is still created, up to the day itself
    expect((await run('2031-05-31T01:00:00Z')).created).toBe(1);
    expect((await made(p)).map((x) => x.date)).toEqual(['2031-02-28', '2031-05-31']);
    await admin(`update distribution_schedules set active = false`);
  });

  it('the country time zone decides the date, and the title follows the language it was saved in', async () => {
    const p = await program('tz');
    await schedule(p, ', day, days_before, title_lang', `, 10, 1, 'ar'`);
    expect((await run('2031-01-08T21:59:00Z')).created).toBe(0); // still 8 January in Gaza
    expect((await run('2031-01-08T22:01:00Z')).created).toBe(1); // 9 January in Gaza
    expect(await made(p)).toEqual([{ title: 'كفالة – يناير 2031', date: '2031-01-10', status: 'pending' }]);
    await admin(`update distribution_schedules set active = false`);
  });

  it('one schedule that fails does not stop the others, and the run reports it', async () => {
    const bad = await program('aaa');
    const good = await program('bbb');
    await schedule(bad);
    await schedule(good);
    await admin(`create function public.boom() returns trigger language plpgsql as $$ begin if new.program_id = '${bad}' then raise exception 'boom'; end if; return new; end $$`);
    await admin(`create trigger boom before insert on distributions for each row execute function public.boom()`);
    const logs: Record<string, unknown>[] = [];
    await expect(runScheduleNightly(tdb.asRole('app_worker'), (l) => void logs.push(l), new Date('2031-03-01T01:00:00Z'))).rejects.toThrow('1 scheduled');
    expect((await made(good)).length).toBe(1);
    expect((await made(bad)).length).toBe(0);
    expect(logs.map((l) => l.event)).toEqual(['distributions.schedule_failed', 'distributions.schedule_nightly']);
    expect(await admin(`select 1 from outbox_messages`)).toEqual([]);
  });
});
