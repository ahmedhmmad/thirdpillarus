import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { sql } from 'kysely';
import { startTestDb, type TestDb } from '@bms/test-db';

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

async function admin<T extends pg.QueryResultRow = Row>(url: string, text: string, params: unknown[] = []): Promise<T[]> {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try {
    return (await c.query<T>(text, params)).rows;
  } finally {
    await c.end();
  }
}

/** 0037: distributions, items, stations, recipients, staff and funding (Phase 3b, Task 3). */
describe('distributions schema (0037)', () => {
  let db: TestDb;
  let gz: string, wb: string, program: string, locGz: string, locWb: string;
  const U = '00000000-0000-0000-0000-000000000001';
  const api = (countries: string[]) => db.asRole('app_api', countries, U);
  const a = (text: string, params: unknown[] = []) => admin(db.url, text, params);

  const dist = async (over: Record<string, unknown> = {}, country = gz, loc = locGz) => {
    const ref = (await a(`select 1`)).length && `T-${Math.random().toString(36).slice(2, 10)}`;
    const v: Record<string, unknown> = {
      country_id: country, ref_code: ref, program_id: program, title: 'Winter', date: '2031-01-10', location_id: loc,
      fund_rule: 'zakat_and_sadaqah', currency: 'USD', ...over,
    };
    const cols = Object.keys(v);
    return (await a(`insert into distributions (${cols.join(',')}) values (${cols.map((_, i) => `$${i + 1}`).join(',')}) returning *`, Object.values(v)))[0]!;
  };
  let n = 0;
  const household = async (country = gz) => {
    const hh = (await a(`insert into households (country_id, status, intake_source, preferred_language) values ($1,'active','staff','ar') returning id`, [country]))[0]!.id;
    const p = (await a(`insert into persons (country_id, household_id, role_in_household, name_en) values ($1,$2,'head',$3) returning id`, [country, hh, `P${n++}`]))[0]!.id;
    return { hh, p };
  };
  const recipient = (d: Row, h: { hh: string; p: string }, withPerson = false) =>
    a(`insert into distribution_recipients (country_id, distribution_id, household_id, person_id) values ($1,$2,$3,$4) returning *`, [d.country_id, d.id, h.hh, withPerson ? h.p : null]);

  beforeAll(async () => {
    db = await startTestDb();
    await db.migrate();
    gz = (await a(`select id from countries where code = 'GZ'`))[0]!.id;
    wb = (await a(`select id from countries where code = 'WB'`))[0]!.id;
    program = (await a(`insert into programs (code, name_ar, name_en) values ('ORPH','y','Orphans') returning id`))[0]!.id;
    locGz = (await a(`insert into locations (country_id, name, address, map_url) values ($1,'Hall','S1','https://maps.google.com/?q=1') returning id`, [gz]))[0]!.id;
    locWb = (await a(`insert into locations (country_id, name, address, map_url) values ($1,'Hall','S1','https://maps.google.com/?q=1') returning id`, [wb]))[0]!.id;
    await a(`insert into users (id, email, name_en) values ($1, 'u@example.org', 'U') on conflict do nothing`, [U]);
  });
  afterAll(() => db?.stop());

  it('refuses held_trust unless the fund rule is zakat_only, and late_until before the date', async () => {
    await expect(dist({ funding_source: 'held_trust', fund_rule: 'zakat_and_sadaqah' })).rejects.toMatchObject({ code: '23514' });
    await expect(dist({ funding_source: 'held_trust', fund_rule: 'sadaqah_only' })).rejects.toMatchObject({ code: '23514' });
    await dist({ funding_source: 'held_trust', fund_rule: 'zakat_only' });
    await expect(dist({ late_until: '2031-01-09' })).rejects.toMatchObject({ code: '23514' });
    await dist({ late_until: '2031-01-10' });
    await expect(dist({ recipients_collected: -1 })).rejects.toMatchObject({ code: '23514' });
  });

  it('refuses a location of another country', async () => {
    await expect(dist({}, gz, locWb)).rejects.toMatchObject({ code: '23503' });
  });

  it('creates exactly one station and one Third Pillar funding row on insert', async () => {
    const d = await dist();
    const st = await a(`select position from distribution_stations where distribution_id = $1`, [d.id]);
    expect(st).toHaveLength(1);
    const f = await a(`select partner_id, budget_minor, position from distribution_funding where distribution_id = $1`, [d.id]);
    expect(f).toEqual([{ partner_id: null, budget_minor: null, position: 1000 }]);
    await expect(a(`insert into distribution_funding (distribution_id, position) values ($1, 1000)`, [d.id])).rejects.toMatchObject({ code: '23505' });
    await expect(a(`insert into distribution_funding (distribution_id, position, budget_minor) values ($1, 1001, 5)`, [d.id])).rejects.toMatchObject({ code: '23514' });
  });

  it('never deletes the Third Pillar funding row, and deletes partner budgets only until close (0038)', async () => {
    const d = await dist({ status: 'pending' });
    await expect(a(`delete from distribution_funding where distribution_id = $1 and partner_id is null`, [d.id])).rejects.toMatchObject({ code: '23514' });
    const p = (await a(`insert into partners (name, type, status) values ('Budget partner', 'charity', 'draft') returning id`))[0]!.id;
    await a(`insert into distribution_funding (distribution_id, partner_id, budget_minor, fund, position) values ($1,$2,500,'zakat',1)`, [d.id, p]);
    await a(`delete from distribution_funding where distribution_id = $1 and partner_id is not null`, [d.id]);
    await a(`insert into distribution_funding (distribution_id, partner_id, budget_minor, fund, position) values ($1,$2,500,'zakat',1)`, [d.id, p]);
    await a(`update distributions set status = 'closed', closed_at = now() where id = $1`, [d.id]);
    await expect(a(`delete from distribution_funding where distribution_id = $1 and partner_id is not null`, [d.id])).rejects.toMatchObject({ code: '23514' });
  });

  it('numbers references DST-GZ-0001, 0002 and never repeats under concurrent calls', async () => {
    const first = (await sql<Row>`select app.next_distribution_ref(${gz}::uuid) as r`.execute(api([gz]))).rows[0]!.r;
    const second = (await sql<Row>`select app.next_distribution_ref(${gz}::uuid) as r`.execute(api([gz]))).rows[0]!.r;
    expect([first, second]).toEqual(['DST-GZ-0001', 'DST-GZ-0002']);
    const many = await Promise.all(Array.from({ length: 6 }, () => sql<Row>`select app.next_distribution_ref(${gz}::uuid) as r`.execute(api([gz]))));
    const refs = many.map((r) => r.rows[0]!.r);
    expect(new Set(refs).size).toBe(6);
    await expect(sql`select app.next_distribution_ref(${wb}::uuid)`.execute(api([gz]))).rejects.toThrow(/not in session scope/);
    await expect(sql`select 1 from distribution_ref_counters`.execute(api([gz]))).rejects.toThrow(/permission denied/);
  });

  it('allows one recipient per household in a household distribution', async () => {
    const d = await dist();
    const h = await household();
    await recipient(d, h);
    await expect(recipient(d, h)).rejects.toMatchObject({ code: '23505' });
    await expect(recipient(d, h, true)).rejects.toMatchObject({ code: '23514' });
  });

  it('requires person_id exactly in a person distribution', async () => {
    const d = await dist({ unit: 'person' });
    const h = await household();
    await expect(recipient(d, h)).rejects.toMatchObject({ code: '23514' });
    const r = (await recipient(d, h, true))[0]!;
    expect(r.station_id).toBeTruthy();
    await expect(recipient(d, h, true)).rejects.toMatchObject({ code: '23505' });
  });

  it('refuses a person from another household, and keeps recipient keys fixed', async () => {
    const d = await dist({ unit: 'person' });
    const h = await household();
    const other = await household();
    await expect(a(`insert into distribution_recipients (country_id, distribution_id, household_id, person_id) values ($1,$2,$3,$4)`, [gz, d.id, h.hh, other.p])).rejects.toMatchObject({ code: '23514' });
    const r = (await recipient(d, h, true))[0]!;
    await expect(a(`update distribution_recipients set household_id = $2 where id = $1`, [r.id, other.hh])).rejects.toMatchObject({ code: '23514' });
    await expect(a(`update distribution_recipients set person_id = null where id = $1`, [r.id])).rejects.toMatchObject({ code: '23514' });
  });

  it('does not revive a removed recipient on a closed distribution', async () => {
    const d = await dist();
    const r = (await recipient(d, await household()))[0]!;
    await a(`update distribution_recipients set status = 'removed' where id = $1`, [r.id]);
    await a(`update distributions set status = 'closed' where id = $1`, [d.id]);
    await expect(a(`update distribution_recipients set status = 'waiting' where id = $1`, [r.id])).rejects.toMatchObject({ code: '23514' });
    const open = await dist();
    const r2 = (await recipient(open, await household()))[0]!;
    await a(`update distribution_recipients set status = 'removed' where id = $1`, [r2.id]);
    await a(`update distribution_recipients set status = 'waiting' where id = $1`, [r2.id]);
  });

  it('refuses recipients on a closed or cancelled distribution', async () => {
    for (const status of ['closed', 'cancelled']) {
      const d = await dist({ status });
      await expect(recipient(d, await household())).rejects.toMatchObject({ code: '23514' });
    }
  });

  it('fixes unit and items once a recipient exists or after scheduled', async () => {
    const d = await dist();
    await a(`insert into distribution_items (distribution_id, kind, amount_minor) values ($1,'cash',1000)`, [d.id]);
    await expect(a(`insert into distribution_items (distribution_id, kind, amount_minor) values ($1,'cash',5)`, [d.id])).rejects.toMatchObject({ code: '23505' });
    await a(`update distributions set unit = 'person' where id = $1`, [d.id]);
    await a(`update distributions set unit = 'household' where id = $1`, [d.id]);
    await recipient(d, await household());
    await expect(a(`update distributions set unit = 'person' where id = $1`, [d.id])).rejects.toMatchObject({ code: '23514' });
    await expect(a(`insert into distribution_items (distribution_id, kind, amount_minor) values ($1,'food_parcel',5)`, [d.id])).rejects.toMatchObject({ code: '23514' });
    await expect(a(`insert into distribution_items (distribution_id, kind, amount_minor) values ($1,'cash',0)`, [(await dist()).id])).rejects.toMatchObject({ code: '23514' });
    const s = await dist({ status: 'scheduled' });
    await expect(a(`update distributions set unit = 'person' where id = $1`, [s.id])).rejects.toMatchObject({ code: '23514' });
    await expect(a(`insert into distribution_items (distribution_id, kind, amount_minor) values ($1,'cash',5)`, [s.id])).rejects.toMatchObject({ code: '23514' });
  });

  it('keeps a WB distribution away from a GZ user, in every child table', async () => {
    const d = await dist({}, wb, locWb);
    const g = await dist();
    await a(`insert into distribution_staff (distribution_id, user_id) select $1, id from users limit 1`, [d.id]);
    const seen = (await sql<Row>`select id from distributions`.execute(api([gz]))).rows.map((r) => r.id);
    expect(seen).toContain(g.id);
    expect(seen).not.toContain(d.id);
    for (const t of ['distribution_stations', 'distribution_funding', 'distribution_staff']) {
      const rows = (await sql<Row>`select distribution_id from ${sql.table(t)} where distribution_id = ${d.id}::uuid`.execute(api([gz]))).rows;
      expect(rows).toHaveLength(0);
    }
    await expect(sql`insert into distribution_stations (distribution_id, name, position) values (${d.id}::uuid, 'x', 2)`.execute(api([gz]))).rejects.toThrow(/row-level security/);
    await sql`insert into distribution_stations (distribution_id, name, position) values (${g.id}::uuid, 'Second', 2)`.execute(api([gz]));
  });

  it('gives app_api no delete on distributions, stations or recipients (items and funding only as a set, 0038), and removal is a status', async () => {
    for (const t of ['distributions', 'distribution_stations', 'distribution_recipients']) {
      await expect(sql`delete from ${sql.table(t)}`.execute(api([gz]))).rejects.toThrow(/permission denied/);
    }
    const d = await dist();
    const r = (await recipient(d, await household()))[0]!;
    await sql`update distribution_recipients set status = 'removed' where id = ${r.id}::uuid`.execute(api([gz]));
    await expect(sql`select 1 from distribution_ref_counters`.execute(api([gz]))).rejects.toThrow(/permission denied/);
    await expect(sql`select 1 from distributions`.execute(db.asRole('app_worker'))).rejects.toThrow(/permission denied/);
  });

  it('ties assistance events to a distribution and collection only for the distribution source', async () => {
    const d = await dist();
    const h = await household();
    const prog = program;
    const ev = (over: Record<string, unknown>) => {
      const v: Record<string, unknown> = {
        country_id: gz, household_id: h.hh, person_id: h.p, collected_by_person_id: h.p, program_id: prog, type: 'monthly_cash',
        method: 'cash', amount_minor: 100, currency: 'USD', fund: 'sadaqah', funding_source: 'pool', event_date: '2031-01-10',
        usd_per_unit: 1, usd_amount_minor: 100, ...over,
      };
      const cols = Object.keys(v);
      return sql.raw(`insert into assistance_events (${cols.join(',')}) values (${cols.map((c) => `'${v[c]}'`).join(',')})`).execute(api([gz]));
    };
    const i1 = (await a(`insert into distribution_items (distribution_id, kind, amount_minor) values ($1,'cash',100) returning id`, [d.id]))[0]!.id;
    const i2 = (await a(`insert into distribution_items (distribution_id, kind, amount_minor) values ($1,'blankets',100) returning id`, [d.id]))[0]!.id;
    const coll = '11111111-1111-4111-8111-111111111111';
    const rec = (await recipient(d, h))[0]!;
    await a(`insert into collection_events (id, country_id, distribution_id, recipient_id, household_id, station_id, method, mode, staff_user_id, device_time, late, collected_by_person_id)
      values ($1,$2,$3,$4,$5,$6,'manual','online',$7,now(),false,$8)`, [coll, gz, d.id, rec.id, h.hh, rec.station_id, U, h.p]);
    await expect(ev({ source: 'distribution' })).rejects.toMatchObject({ code: '23514' });
    await expect(ev({ source: 'distribution', distribution_id: d.id })).rejects.toMatchObject({ code: '23514' });
    await expect(ev({ source: 'web', distribution_id: d.id, collection_id: coll })).rejects.toMatchObject({ code: '23514' });
    await expect(ev({ source: 'web', collection_id: coll })).rejects.toMatchObject({ code: '23514' });
    await expect(ev({ source: 'distribution', distribution_id: d.id, collection_id: coll })).rejects.toMatchObject({ code: '23514' });
    await expect(ev({ source: 'web', distribution_item_id: i1 })).rejects.toMatchObject({ code: '23514' });
    await ev({ source: 'distribution', distribution_id: d.id, collection_id: coll, distribution_item_id: i1 });
    // one collection writes one event per item; the same pair twice is refused
    await ev({ source: 'distribution', distribution_id: d.id, collection_id: coll, distribution_item_id: i2 });
    await expect(ev({ source: 'distribution', distribution_id: d.id, collection_id: coll, distribution_item_id: i1 })).rejects.toMatchObject({ code: '23505' });
    await ev({ source: 'web' });
  });

  it('has RLS forced and the audit trigger on every new table', async () => {
    const tables = ['distributions', 'distribution_items', 'distribution_stations', 'distribution_recipients', 'distribution_staff', 'distribution_funding'];
    const rows = await a(`select c.relname, c.relrowsecurity rls, c.relforcerowsecurity force,
        exists (select 1 from pg_trigger t where t.tgrelid = c.oid and t.tgname = 'audit_row') audited
      from pg_class c where c.relnamespace = 'public'::regnamespace and c.relname = any($1) order by 1`, [tables]);
    expect(rows).toEqual(tables.slice().sort().map((relname) => ({ relname, rls: true, force: true, audited: true })));
  });
});
