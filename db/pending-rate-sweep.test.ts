import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { sql } from 'kysely';
import { startTestDb, type TestDb } from '@bms/test-db';

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

/** Runs one statement as the superuser (RLS bypassed, triggers apply), with app.user_id set when `user` is given. */
async function admin<T extends pg.QueryResultRow = Row>(url: string, text: string, params: unknown[] = [], user?: string): Promise<T[]> {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try {
    if (user) await c.query(`select set_config('app.user_id', $1, false)`, [user]);
    return (await c.query<T>(text, params)).rows;
  } finally {
    await c.end();
  }
}

/** 0034: app.sweep_pending_rates, the worker's way to resolve pending_rate through app.resolve_event_flag_internal. */
describe('pending-rate sweep (0034)', () => {
  let db: TestDb;
  let gz: string, hh: string, p: string, program: string;
  const LOGGER = '00000000-0000-0000-0000-00000000000a';

  const pending = async (currency: string, date: string, amountMinor: number, over: Record<string, unknown> = {}) => {
    const v: Record<string, unknown> = {
      country_id: gz, household_id: hh, person_id: p, collected_by_person_id: p, program_id: program, type: 'food_parcel', method: 'cash',
      amount_minor: amountMinor, currency, fund: 'sadaqah', funding_source: 'pool', event_date: date, flag_pending_rate: true, ...over,
    };
    const cols = Object.keys(v);
    return (await admin(db.url, `insert into assistance_events (${cols.join(', ')}) values (${cols.map((_, i) => `$${i + 1}`).join(', ')}) returning id`, Object.values(v), LOGGER))[0]!.id as string;
  };
  const sweep = async (currency: string | null) =>
    (await sql<{ n: number }>`select app.sweep_pending_rates(${currency}::char(3)) as n`.execute(db.asRole('app_worker'))).rows[0]!.n;
  const ev = async (id: string) =>
    (await admin(db.url, `select flag_pending_rate, rate_id, usd_amount_minor::text as usd from assistance_events where id = $1`, [id]))[0]!;

  beforeAll(async () => {
    db = await startTestDb();
    await db.migrate();
    gz = (await admin(db.url, `select id from countries where code = 'GZ'`))[0]!.id;
    hh = (await admin(db.url, `insert into households (country_id, status, intake_source, preferred_language) values ($1,'active','staff','ar') returning id`, [gz]))[0]!.id;
    p = (await admin(db.url, `insert into persons (country_id, household_id, role_in_household, name_en) values ($1,$2,'head','P') returning id`, [gz, hh]))[0]!.id;
    program = (await admin(db.url, `insert into programs (code, name_ar, name_en) values ('FOOD','f','Food') returning id`))[0]!.id;
  });
  afterAll(() => db?.stop());

  it('only app_worker may run the sweep; nobody outside the definers may call the internal resolution', async () => {
    const grants = await admin(db.url, `
      select r.rolname, has_function_privilege(r.rolname, 'app.sweep_pending_rates(char)', 'execute') as sweep,
             has_function_privilege(r.rolname, 'app.resolve_event_flag_internal(uuid, text, text, uuid)', 'execute') as internal
      from pg_roles r where r.rolname in ('app_api', 'app_worker', 'app_hooks', 'app_public') order by 1`);
    expect(grants).toEqual([
      { rolname: 'app_api', sweep: false, internal: false },
      { rolname: 'app_hooks', sweep: false, internal: false },
      { rolname: 'app_public', sweep: false, internal: false },
      { rolname: 'app_worker', sweep: true, internal: false },
    ]);
    await expect(sql`select app.sweep_pending_rates('ILS')`.execute(db.asRole('app_api', [gz], LOGGER))).rejects.toThrow(/permission denied/);
    const def = await admin(db.url, `select prosecdef, proconfig from pg_proc where proname = 'sweep_pending_rates'`);
    expect(def).toEqual([{ prosecdef: true, proconfig: ['search_path=pg_catalog'] }]);
  });

  it('filters by currency; resolves with no user (the system) and audits it; a second run changes nothing', async () => {
    const egp = await pending('EGP', '2031-05-10', 10000);
    const ils = await pending('ILS', '2031-05-10', 10000);
    await admin(db.url, `insert into rates (rate_date, currency, usd_per_unit, source, status) values ('2031-05-01','EGP',0.02,'manual','confirmed'), ('2031-05-01','ILS',0.27,'manual','confirmed')`);
    expect(await sweep('ILS')).toBe(1);
    expect((await ev(egp)).flag_pending_rate).toBe(true);
    expect(await ev(ils)).toMatchObject({ flag_pending_rate: false, usd: '2700' });
    const [res] = await admin(db.url, `select resolved_by, reason from event_resolutions where event_id = $1`, [ils]);
    expect(res).toEqual({ resolved_by: null, reason: 'rate confirmed' });
    const audit = await admin(db.url, `select user_id, context ->> 'flag' as flag from audit_log where action = 'event_flag_cleared' and context ->> 'eventId' = $1`, [ils]);
    expect(audit).toEqual([{ user_id: null, flag: 'pending_rate' }]);
    // null = every currency
    expect(await sweep(null)).toBe(1);
    expect(await ev(egp)).toMatchObject({ flag_pending_rate: false, usd: '200' });
    expect(await sweep(null)).toBe(0);
  });

  it('an event and its reversal, both pending, resolve together at the same rate; the partner is skipped, not failed (R20)', async () => {
    const orig = await pending('JOD', '2031-06-02', 1000);
    const rev = await pending('JOD', '2031-06-02', -1000, { reverses_event_id: orig });
    const rate = (await admin(db.url, `insert into rates (rate_date, currency, usd_per_unit, source, status) values ('2031-06-01','JOD',1.41,'manual','confirmed') returning id`))[0]!.id;
    expect(await sweep('JOD')).toBe(2);
    expect(await ev(orig)).toEqual({ flag_pending_rate: false, rate_id: rate, usd: '141' });
    expect(await ev(rev)).toEqual({ flag_pending_rate: false, rate_id: rate, usd: '-141' });
    const rows = await admin(db.url, `select event_id, usd_amount_minor::text as usd from event_resolutions where event_id in ($1, $2) order by usd_amount_minor`, [orig, rev]);
    expect(rows).toEqual([{ event_id: rev, usd: '-141' }, { event_id: orig, usd: '141' }]);
  });

  it('one event that fails does not abort the run: the others resolve and the bad one stays pending', async () => {
    const bad = await pending('ILS', '2031-08-05', 10000);
    const good = await pending('ILS', '2031-08-06', 10000);
    await admin(db.url, `insert into rates (rate_date, currency, usd_per_unit, source, status) values ('2031-08-01','ILS',0.3,'manual','confirmed')`);
    await admin(db.url, `create function public.test_block_event() returns trigger language plpgsql as $$ begin
      if new.id = '${bad}' then raise exception 'boom'; end if; return new; end $$`);
    await admin(db.url, `create trigger test_block_event before update on assistance_events for each row execute function public.test_block_event()`);
    try {
      expect(await sweep('ILS')).toBe(1);
    } finally {
      await admin(db.url, `drop trigger test_block_event on assistance_events; drop function public.test_block_event()`);
    }
    expect((await ev(bad)).flag_pending_rate).toBe(true);
    expect(await ev(good)).toMatchObject({ flag_pending_rate: false, usd: '3000' });
    // with the fault gone, the next sweep picks the bad one up
    expect(await sweep('ILS')).toBe(1);
    expect(await ev(bad)).toMatchObject({ flag_pending_rate: false, usd: '3000' });
  });

  it('a rate replaced by a confirmed correction does not count, as in resolve_event_flag', async () => {
    const e = await pending('ILS', '2031-07-05', 10000);
    const old = (await admin(db.url, `insert into rates (rate_date, currency, usd_per_unit, source, status) values ('2031-07-03','ILS',0.25,'manual','confirmed') returning id`))[0]!.id;
    const fix = (await admin(db.url, `insert into rates (rate_date, currency, usd_per_unit, source, status, supersedes_id, reason) values ('2031-07-03','ILS',0.26,'manual','confirmed',$1,'typo') returning id`, [old]))[0]!.id;
    expect(await sweep('ILS')).toBe(1);
    expect(await ev(e)).toEqual({ flag_pending_rate: false, rate_id: fix, usd: '2600' });
  });
});
