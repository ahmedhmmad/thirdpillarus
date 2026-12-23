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

/** 0040: collections, collection reversals and the scan log (Phase 3b, Task 6). */
describe('collections schema (0040)', () => {
  let db: TestDb;
  let gz: string, program: string, loc: string;
  const U = '00000000-0000-0000-0000-000000000001';
  const api = (countries: string[]) => db.asRole('app_api', countries, U);
  const a = (text: string, params: unknown[] = []) => admin(db.url, text, params);
  let n = 0;

  async function setup(): Promise<{ d: Row; rec: Row; hh: string; p: string }> {
    const d = (await a(`insert into distributions (country_id, ref_code, program_id, title, date, location_id, fund_rule, currency)
      values ($1,$2,$3,'W','2031-01-10',$4,'zakat_and_sadaqah','USD') returning *`, [gz, `T-${n++}-${Math.random().toString(36).slice(2, 8)}`, program, loc]))[0]!;
    const hh = (await a(`insert into households (country_id, status, intake_source, preferred_language) values ($1,'active','staff','ar') returning id`, [gz]))[0]!.id;
    const p = (await a(`insert into persons (country_id, household_id, role_in_household, name_en) values ($1,$2,'head','P') returning id`, [gz, hh]))[0]!.id;
    await a(`insert into distribution_items (distribution_id, kind, amount_minor) values ($1,'cash',100), ($1,'blankets',100)`, [d.id]);
    const rec = (await a(`insert into distribution_recipients (country_id, distribution_id, household_id) values ($1,$2,$3) returning *`, [gz, d.id, hh]))[0]!;
    return { d, rec, hh, p };
  }
  const collect = (s: { d: Row; rec: Row; hh: string; p: string }, over: Record<string, unknown> = {}, as: 'admin' | 'api' = 'admin') => {
    const v: Record<string, unknown> = {
      id: crypto.randomUUID(), country_id: gz, distribution_id: s.d.id, recipient_id: s.rec.id, household_id: s.hh, station_id: s.rec.station_id,
      method: 'manual', mode: 'online', staff_user_id: U, device_time: '2031-01-10T10:00:00Z', late: false, collected_by_person_id: s.p, ...over,
    };
    const cols = Object.keys(v);
    if (as === 'admin') return a(`insert into collection_events (${cols.join(',')}) values (${cols.map((_, i) => `$${i + 1}`).join(',')}) returning *`, Object.values(v));
    return sql.raw(`insert into collection_events (${cols.join(',')}) values (${cols.map((c) => (v[c] === null ? 'null' : `'${v[c]}'`)).join(',')})`).execute(api([gz])).then(() => [] as Row[]);
  };

  beforeAll(async () => {
    db = await startTestDb();
    await db.migrate();
    gz = (await a(`select id from countries where code = 'GZ'`))[0]!.id;
    program = (await a(`insert into programs (code, name_ar, name_en) values ('ORPH','y','Orphans') returning id`))[0]!.id;
    loc = (await a(`insert into locations (country_id, name, address, map_url) values ($1,'Hall','S1','https://maps.google.com/?q=1') returning id`, [gz]))[0]!.id;
    await a(`insert into users (id, email, name_en) values ($1, 'u@example.org', 'U') on conflict do nothing`, [U]);
  });
  afterAll(() => db?.stop());

  it('allows one accepted collection per recipient, any number of flagged duplicates, and a new one after a reversal', async () => {
    const s = await setup();
    const first = (await collect(s))[0]!;
    await expect(collect(s)).rejects.toMatchObject({ code: '23505' });
    // a duplicate needs its reason, and then marks the household
    await expect(collect(s, { duplicate: true })).rejects.toMatchObject({ code: '23514' });
    await collect(s, { duplicate: true, override_reason: 'supervisor said so' });
    await collect(s, { duplicate: true, override_reason: 'again' });
    expect((await a(`select collected_twice from households where id = $1`, [s.hh]))[0]!.collected_twice).toBe(true);
    // reversal: the definer path only, and only with its reversal row
    await expect(sql`select app.mark_collection_reversed(${first.id}::uuid)`.execute(api([gz]))).rejects.toThrow(/reversal_missing/);
    await sql`insert into collection_reversals (country_id, collection_id, reversal_event_ids, reason) values (${gz}::uuid, ${first.id}::uuid, array[gen_random_uuid()], 'wrong family')`.execute(api([gz]));
    await a(`update distribution_recipients set status = 'collected' where id = $1`, [s.rec.id]);
    await sql`select app.mark_collection_reversed(${first.id}::uuid)`.execute(api([gz]));
    expect((await a(`select reversed from collection_events where id = $1`, [first.id]))[0]!.reversed).toBe(true);
    // the family waits again only when none of its collections stands
    const status = async () => (await a(`select status from distribution_recipients where id = $1`, [s.rec.id]))[0]!.status;
    expect(await status()).toBe('collected');
    for (const d of await a(`select id from collection_events where recipient_id = $1 and duplicate`, [s.rec.id])) {
      expect(await status()).toBe('collected');
      await sql`insert into collection_reversals (country_id, collection_id, reversal_event_ids, reason) values (${gz}::uuid, ${d.id}::uuid, array[gen_random_uuid()], 'wrong family')`.execute(api([gz]));
      await sql`select app.mark_collection_reversed(${d.id}::uuid)`.execute(api([gz]));
    }
    expect(await status()).toBe('waiting');
    await collect(s);
    await expect(sql`select app.mark_collection_reversed(${first.id}::uuid)`.execute(api([gz]))).rejects.toThrow(/already_reversed/);
  });

  it('is add-only for app_api and for everyone but the one reversal path', async () => {
    const s = await setup();
    const c = (await collect(s))[0]!;
    for (const t of ['collection_events', 'collection_reversals', 'scan_log']) {
      await expect(sql.raw(`update ${t} set country_id = country_id`).execute(api([gz]))).rejects.toThrow(/permission denied/);
      await expect(sql.raw(`delete from ${t}`).execute(api([gz]))).rejects.toThrow(/permission denied/);
      await expect(sql.raw(`truncate ${t}`).execute(api([gz]))).rejects.toThrow(/permission denied/);
    }
    await expect(a(`update collection_events set late = true where id = $1`, [c.id])).rejects.toMatchObject({ code: '42501' });
    await expect(a(`update collection_events set reversed = true where id = $1`, [c.id])).resolves.toBeDefined();
    await expect(a(`update collection_events set reversed = false where id = $1`, [c.id])).rejects.toMatchObject({ code: '42501' });
    await expect(a(`delete from collection_events where id = $1`, [c.id])).rejects.toMatchObject({ code: '42501' });
    await sql`insert into scan_log (country_id, distribution_id, household_id, result) values (${gz}::uuid, ${s.d.id}::uuid, ${s.hh}::uuid, 'not_eligible_for_fund')`.execute(api([gz]));
    await expect(a(`update scan_log set result = 'x'`)).rejects.toMatchObject({ code: '42501' });
  });

  it('scopes collections by country and keeps a station of another distribution out', async () => {
    const s = await setup();
    const other = await setup();
    await expect(collect(s, { station_id: other.rec.station_id })).rejects.toMatchObject({ code: '23503' });
    await expect(collect(s, {}, 'api')).resolves.toBeDefined();
    const wb = (await a(`select id from countries where code = 'WB'`))[0]!.id;
    const seen = await sql<{ n: string }>`select count(*)::text n from collection_events`.execute(api([wb]));
    expect(seen.rows[0]!.n).toBe('0');
  });

  it('refuses an event whose item or collection belongs to another distribution, and keeps one event per collected item', async () => {
    const s = await setup();
    const o = await setup();
    const item = (d: Row, kind: string) => a(`select id from distribution_items where distribution_id = $1 and kind = $2`, [d.id, kind]).then((r) => r[0]!.id as string);
    const own1 = await item(s.d, 'cash');
    const own2 = await item(s.d, 'blankets');
    const foreign = await item(o.d, 'cash');
    const coll = (await collect(s))[0]!;
    const ev = (over: Record<string, unknown>) => {
      const v: Record<string, unknown> = {
        country_id: gz, household_id: s.hh, person_id: s.p, collected_by_person_id: s.p, program_id: program, type: 'monthly_cash', method: 'cash',
        amount_minor: 100, currency: 'USD', fund: 'sadaqah', funding_source: 'pool', event_date: '2031-01-10', usd_per_unit: 1, usd_amount_minor: 100,
        source: 'distribution', distribution_id: s.d.id, collection_id: coll.id, distribution_item_id: own1, ...over,
      };
      const cols = Object.keys(v);
      return sql.raw(`insert into assistance_events (${cols.join(',')}) values (${cols.map((c) => `'${v[c]}'`).join(',')})`).execute(api([gz]));
    };
    await expect(ev({ distribution_item_id: foreign })).rejects.toMatchObject({ code: '23503' });
    await expect(ev({ distribution_id: o.d.id, distribution_item_id: foreign })).rejects.toMatchObject({ code: '23503' });
    await ev({});
    await ev({ distribution_item_id: own2 });
    await expect(ev({})).rejects.toMatchObject({ code: '23505' });
    // the unique (collection_id, item) serves lookups by collection, so the old single-column index is gone
    const idx = await a(`select 1 from pg_indexes where tablename = 'assistance_events' and indexname = 'assistance_events_collection'`);
    expect(idx).toHaveLength(0);
  });

  it('has RLS forced and the audit trigger on the new tables', async () => {
    const tables = ['collection_events', 'collection_reversals', 'scan_log'];
    const rows = await a(`select c.relname, c.relrowsecurity rls, c.relforcerowsecurity force,
        exists (select 1 from pg_trigger t where t.tgrelid = c.oid and t.tgname = 'audit_row') audited
      from pg_class c where c.relnamespace = 'public'::regnamespace and c.relname = any($1) order by 1`, [tables]);
    expect(rows).toEqual(tables.slice().sort().map((relname) => ({ relname, rls: true, force: true, audited: true })));
  });
});
