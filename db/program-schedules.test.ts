import { cpSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { sql } from 'kysely';
import { bootstrapMasterRoles, dropSeededPrograms, startTestDb, type TestDb } from '@bms/test-db';
import { migrate } from './migrate';

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const run = async (url: string, text: string, params: unknown[] = []): Promise<Row[]> => {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try { return (await c.query(text, params)).rows; } finally { await c.end(); }
};

/** 0092 and 0093 on a database that already has programs, as staging does. */
describe('program settings and schedules (0092, 0093)', () => {
  let db: TestDb;
  let gz: string, eg: string, loc: string, monthly: string, orphans: string, once: string;
  const a = (text: string, params: unknown[] = []) => run(db.url, text, params);
  const one = async (text: string, params: unknown[] = []) => (await a(text, params))[0]!;

  beforeAll(async () => {
    db = await startTestDb();
    await bootstrapMasterRoles(db.url);
    // everything before 0092, then rows, then the rest
    const dir = mkdtempSync(join(tmpdir(), 'mig-'));
    try {
      for (const f of readdirSync(join(__dirname, 'migrations')).filter((x) => x.endsWith('.sql') && x < '0092')) cpSync(join(__dirname, 'migrations', f), join(dir, f));
      await migrate(db.url, dir);
    } finally { rmSync(dir, { recursive: true, force: true }); }
    gz = (await one(`select id from countries where code = 'GZ'`)).id;
    eg = (await one(`select id from countries where code = 'EG'`)).id;
    const prog = async (code: string, extra = '') => (await one(`insert into programs (code, name_ar, name_en${extra && ', ' + extra}) values ($1, $1, $1${extra && ', true'}) returning id`, [code])).id as string;
    monthly = await prog('monthly_p');
    orphans = await prog('orphans', 'choose_children');
    once = await prog('once_p', 'one_off');
    for (const p of [monthly, orphans, once]) await a(`insert into program_countries (program_id, country_id) values ($1, $2)`, [p, gz]);
    await migrate(db.url);
    await dropSeededPrograms(db.url);
    loc = (await one(`insert into locations (country_id, name, address, map_url) values ($1,'Hall','S1','https://maps.google.com/?q=1') returning id`, [gz])).id;
  });
  afterAll(() => db?.stop());

  let n = 0;
  const family = async (o: { program: string; status?: string; household?: string; children?: Array<{ dob: string | null; deceased?: boolean }>; eligible?: boolean }) => {
    n += 1;
    const hh = (await one(`insert into households (country_id, status, intake_source, preferred_language) values ($1,$2,'staff','ar') returning id`, [gz, o.household ?? 'active'])).id as string;
    const head = (await one(`insert into persons (country_id, household_id, role_in_household, name_en) values ($1,$2,'head',$3) returning id`, [gz, hh, `P${n}`])).id as string;
    const kids: string[] = [];
    for (const k of o.children ?? []) kids.push((await one(`insert into persons (country_id, household_id, role_in_household, name_en, dob, deceased) values ($1,$2,'child','K',$3,$4) returning id`, [gz, hh, k.dob, k.deceased ?? false])).id);
    await a(`insert into enrollments (country_id, household_id, program_id, status) values ($1,$2,$3,$4)`, [gz, hh, o.program, o.status ?? 'active']);
    return { hh, head, kids };
  };
  const settings = (p: string, set: string) => a(`update program_countries set ${set} where program_id = $1 and country_id = $2`, [p, gz]);
  const schedule = async (p: string, o: Record<string, unknown> = {}) => {
    const v: Row = { program_id: p, country_id: gz, location_id: loc, fund_rule: 'zakat_and_sadaqah', day: 5, ...o };
    const k = Object.keys(v);
    return (await one(`insert into distribution_schedules (${k.join(',')}) values (${k.map((_, i) => `$${i + 1}`).join(',')}) returning id`, Object.values(v))).id as string;
  };
  const go = async (s: string, date: string) => (await sql<{ r: string }>`select app.schedule_run(${s}::uuid, ${date}::date, 'Title') as r`.execute(db.asRole('app_worker'))).rows[0]!.r;
  const dists = (p: string) => a(`select d.*, to_char(date, 'YYYY-MM-DD') as day, to_char(late_until, 'YYYY-MM-DD') as late from distributions d where program_id = $1 order by d.date`, [p]);
  const listed = (d: string) => a(`select household_id, person_id, status, via from distribution_recipients where distribution_id = $1`, [d]);

  it('fills existing programs: frequency from one_off, a colour each, and each child where children are chosen', async () => {
    const f = await a(`select p.code, pc.frequency, p.label_colour, p.aid_unit, p.category from program_countries pc join programs p on p.id = pc.program_id order by p.code`);
    expect(f.map((x) => [x.code, x.frequency, x.aid_unit, x.category])).toEqual([['monthly_p', 'monthly', 'household', null], ['once_p', 'one_time', 'household', null], ['orphans', 'monthly', 'person', null]]);
    expect(new Set(f.map((x) => x.label_colour)).size).toBe(3);
    // the one-update policy is gone, and a country added later takes the program's frequency
    expect(await a(`select 1 from pg_policies where policyname = 'tmp_0092'`)).toEqual([]);
    await a(`insert into program_countries (program_id, country_id) values ($1, $2)`, [once, eg]);
    expect((await one(`select frequency from program_countries where program_id = $1 and country_id = $2`, [once, eg])).frequency).toBe('one_time');
  });

  it('one_off follows the frequency, counting countries the saver cannot see', async () => {
    const api = db.asRole('app_api', [eg]);
    await sql`update program_countries set frequency = 'monthly' where program_id = ${once}::uuid and country_id = ${eg}::uuid`.execute(api);
    const oneOff = async () => (await one(`select one_off from programs where id = $1`, [once])).one_off;
    expect(await oneOff()).toBe(false);
    await sql`update program_countries set frequency = 'one_time' where program_id = ${once}::uuid and country_id = ${eg}::uuid`.execute(api);
    expect(await oneOff()).toBe(true);
    await a(`update program_countries set frequency = 'yearly' where program_id = $1 and country_id = $2`, [once, gz]);
    await sql`update program_countries set frequency = 'one_time', slots = 5 where program_id = ${once}::uuid and country_id = ${eg}::uuid`.execute(api);
    expect(await oneOff()).toBe(false); // Gaza, hidden from this session, is not one-time
  });

  it('creates one Pending distribution with the approved, actively enrolled families, and a rerun creates nothing', async () => {
    const inFam = await family({ program: monthly });
    const imported = await family({ program: monthly, household: 'active_imported' });
    await family({ program: monthly, status: 'waiting_list' });
    await family({ program: monthly, household: 'inactive' });
    await family({ program: orphans });
    await settings(monthly, `amount_minor = 15000, currency = 'USD'`);
    const s = await schedule(monthly, { late_days: 14, start_time: '10:00', end_time: '13:00' });
    expect(await go(s, '2031-01-05')).toBe('created');
    expect(await go(s, '2031-01-05')).toBe('done');
    // the day moved after it was created: still the same month
    expect(await go(s, '2031-01-20')).toBe('done');
    const [d, ...rest] = await dists(monthly);
    expect(rest).toEqual([]);
    expect(d).toMatchObject({ status: 'pending', title: 'Title', day: '2031-01-05', late: '2031-01-19', unit: 'household', funding_source: 'pool', recipients_total: 2, created_by: null });
    expect(d!.ref_code).toMatch(/^DST-GZ-\d{4}$/);
    expect((await listed(d!.id)).map((x) => x.household_id).sort()).toEqual([inFam.hh, imported.hh].sort());
    expect(await a(`select kind, amount_minor::text from distribution_items where distribution_id = $1`, [d!.id])).toEqual([{ kind: 'cash', amount_minor: '15000' }]);
    expect(await a(`select partner_id from distribution_funding where distribution_id = $1`, [d!.id])).toEqual([{ partner_id: null }]);
    expect(await a(`select 1 from outbox_messages`)).toEqual([]); // Pending: no message is queued
  });

  it('two jobs at once create one distribution', async () => {
    const s = (await one(`select id from distribution_schedules where program_id = $1`, [monthly])).id;
    const r = await Promise.all([go(s, '2031-02-05'), go(s, '2031-02-05'), go(s, '2031-02-05')]);
    expect(r.sort()).toEqual(['created', 'done', 'done']);
  });

  it('each eligible child: only the chosen children, never one who has died, and families with none are counted', async () => {
    const f = await family({ program: orphans, children: [{ dob: '2020-01-01' }, { dob: '2021-01-01' }, { dob: '2022-01-01', deceased: true }] });
    await a(`insert into program_fit_decisions (household_id, program_id, country_id, decision, child_person_ids) values ($1,$2,$3,'confirm',$4)`, [f.hh, orphans, gz, [f.kids[0], f.kids[2]]]);
    await settings(orphans, `amount_minor = 5000, currency = 'USD'`);
    const manager = (await one(`insert into users (email, name_en) values ('cm@example.org','CM') returning id`)).id;
    await a(`insert into user_country_roles (user_id, country_id, role) values ($1,$2,'country_manager')`, [manager, gz]);
    const other = (await one(`insert into users (email, name_en) values ('cw@example.org','CW') returning id`)).id;
    await a(`insert into user_country_roles (user_id, country_id, role) values ($1,$2,'case_worker')`, [other, gz]);
    const s = await schedule(orphans);
    expect(await go(s, '2031-01-05')).toBe('created');
    const [d] = await dists(orphans);
    expect(await listed(d!.id)).toEqual([{ household_id: f.hh, person_id: f.kids[0], status: 'waiting', via: 'listed' }]);
    // the family enrolled in the first test has no child: left out and told
    expect(await a(`select user_id, kind, payload from staff_notifications`)).toEqual([
      { user_id: manager, kind: 'schedule_created', payload: { programId: orphans, distributionId: d!.id, date: '2031-01-05', count: 1, leftOut: 1 } },
    ]);
  });

  it('without chosen children, every child under 18 on the day', async () => {
    const p = (await one(`insert into programs (code, name_ar, name_en, aid_unit) values ('kids','k','Kids','person') returning id`)).id;
    await a(`insert into program_countries (program_id, country_id, amount_minor, currency) values ($1,$2,100,'USD')`, [p, gz]);
    const f = await family({ program: p, children: [{ dob: '2013-01-06' }, { dob: '2013-01-05' }] });
    const s = await schedule(p);
    await go(s, '2031-01-05');
    expect((await listed((await dists(p))[0]!.id)).map((x) => x.person_id)).toEqual([f.kids[0]]); // the other turns 18 that day
  });

  it('a chosen child who is now 18, or a child with no date of birth, is not listed and the family is reported', async () => {
    const p = (await one(`insert into programs (code, name_ar, name_en, aid_unit, choose_children) values ('chosen','c','Chosen','person',true) returning id`)).id;
    const q = (await one(`insert into programs (code, name_ar, name_en, aid_unit) values ('nodob','n','No date','person') returning id`)).id;
    for (const x of [p, q]) await a(`insert into program_countries (program_id, country_id, amount_minor, currency) values ($1,$2,100,'USD')`, [x, gz]);
    const f = await family({ program: p, children: [{ dob: '2013-01-01' }, { dob: '2020-01-01' }] });
    await a(`insert into program_fit_decisions (household_id, program_id, country_id, decision, child_person_ids) values ($1,$2,$3,'confirm',$4)`, [f.hh, p, gz, f.kids]);
    await go(await schedule(p), '2031-01-05');
    expect((await listed((await dists(p))[0]!.id)).map((x) => x.person_id)).toEqual([f.kids[1]]);
    const g = await family({ program: q, children: [{ dob: '2020-01-01' }, { dob: '2021-01-01' }, { dob: null }] });
    await family({ program: q, children: [{ dob: '2020-01-01' }] });
    await go(await schedule(q), '2031-01-05');
    const [d] = await dists(q);
    expect((await listed(d!.id)).filter((x) => x.household_id === g.hh).map((x) => x.person_id).sort()).toEqual([g.kids[0], g.kids[1]].sort());
    expect(d!.recipients_total).toBe(3);
    const told = async (x: string) => (await one(`select payload from staff_notifications where payload ->> 'programId' = $1`, [x])).payload;
    expect(await told(p)).toMatchObject({ count: 1, leftOut: 1 });
    expect(await told(q)).toMatchObject({ count: 2, leftOut: 1 }); // two families, three children
  });

  it('a program for any member (students) lists the chosen people whatever their age', async () => {
    const p = (await one(`insert into programs (code, name_ar, name_en, aid_unit, choose_children, choose_any_member) values ('study','s','Study','person',true,true) returning id`)).id;
    await a(`insert into program_countries (program_id, country_id, amount_minor, currency) values ($1,$2,100,'USD')`, [p, gz]);
    const f = await family({ program: p, children: [{ dob: '2005-01-01' }, { dob: '2020-01-01' }, { dob: null }, { dob: '2004-01-01' }] });
    await a(`insert into program_fit_decisions (household_id, program_id, country_id, decision, child_person_ids) values ($1,$2,$3,'confirm',$4)`, [f.hh, p, gz, f.kids.slice(0, 3)]);
    await go(await schedule(p), '2031-01-05');
    expect((await listed((await dists(p))[0]!.id)).map((x) => x.person_id).sort()).toEqual(f.kids.slice(0, 3).sort());
    expect((await one(`select payload from staff_notifications where payload ->> 'programId' = $1`, [p])).payload).toMatchObject({ count: 1, leftOut: 0 });
  });

  it('Zakat only lists the eligible only, and says how many were left out', async () => {
    const p = (await one(`insert into programs (code, name_ar, name_en) values ('zk','z','Zakat') returning id`)).id;
    await a(`insert into program_countries (program_id, country_id, amount_minor, currency) values ($1,$2,100,'USD')`, [p, gz]);
    await family({ program: p });
    const s = await schedule(p, { fund_rule: 'zakat_only' });
    expect(await go(s, '2031-01-05')).toBe('created');
    expect(await listed((await dists(p))[0]!.id)).toEqual([]);
    expect((await one(`select payload from staff_notifications where payload ->> 'programId' = $1`, [p])).payload).toMatchObject({ count: 0, leftOut: 1 });
  });

  it('a closed location, a stopped program or no amount creates nothing, tells staff once, and is retried', async () => {
    const p = (await one(`insert into programs (code, name_ar, name_en) values ('blk','b','Blocked') returning id`)).id;
    await a(`insert into program_countries (program_id, country_id) values ($1,$2)`, [p, gz]);
    const s = await schedule(p);
    const notes = async () => (await a(`select payload ->> 'reason' as r from staff_notifications where kind = 'schedule_blocked' and payload ->> 'programId' = $1 order by created_at`, [p])).map((x) => x.r);
    expect(await go(s, '2031-01-05')).toBe('blocked');
    expect(await go(s, '2031-01-05')).toBe('blocked');
    expect(await notes()).toEqual(['no_amount']);
    await a(`update program_countries set amount_minor = 100, currency = 'USD' where program_id = $1`, [p]);
    await a(`update locations set active = false where id = $1`, [loc]);
    expect(await go(s, '2031-01-05')).toBe('blocked');
    expect(await notes()).toEqual(['no_amount', 'location_closed']);
    await a(`update locations set active = true where id = $1`, [loc]);
    await a(`update programs set active = false where id = $1`, [p]);
    expect(await go(s, '2031-01-05')).toBe('blocked');
    expect(await notes()).toEqual(['no_amount', 'location_closed', 'program_inactive']);
    expect(await dists(p)).toEqual([]);
    await a(`update programs set active = true where id = $1`, [p]);
    expect(await go(s, '2031-01-05')).toBe('created');
    // switched off: nothing more
    await a(`update distribution_schedules set active = false where id = $1`, [s]);
    expect(await go(s, '2031-02-05')).toBe('done');
  });

  it('today is the country\'s own day, a locked country is left out, and the worker reads only through the functions', async () => {
    const w = db.asRole('app_worker');
    const today = async (at: string) => (await sql<{ today: string }>`select today from app.schedules_active(${at}::timestamptz)`.execute(w)).rows[0]?.today;
    expect(await today('2031-01-04T21:30:00Z')).toBe('2031-01-04');
    expect(await today('2031-01-04T22:30:00Z')).toBe('2031-01-05'); // Gaza is two hours ahead
    await a(`update countries set locked_at = now() where id = $1`, [gz]);
    expect(await today('2031-01-04T22:30:00Z')).toBeUndefined();
    const s = (await one(`select id from distribution_schedules where program_id = $1`, [monthly])).id;
    expect(await go(s, '2031-06-05')).toBe('done');
    await a(`update countries set locked_at = null where id = $1`, [gz]);
    await expect(sql`select * from distribution_schedules`.execute(w)).rejects.toThrow(/permission denied/i);
    await expect(sql`select app.notify_schedule(${gz}::uuid, 'schedule_created', '{}'::jsonb)`.execute(w)).rejects.toThrow(/permission denied/i);
    await expect(sql`select app.schedule_run(${s}::uuid, '2031-07-05'::date, 'x')`.execute(db.asRole('app_api', [gz]))).rejects.toThrow(/permission denied/i);
    // another country's staff see no schedule
    expect((await sql`select 1 from distribution_schedules`.execute(db.asRole('app_api', [eg]))).rows).toEqual([]);
  });
});
