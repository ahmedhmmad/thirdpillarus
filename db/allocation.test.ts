import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { sql } from 'kysely';
import { startTestDb, type TestDb } from '@bms/test-db';

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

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

/** 0042: distribution_allocations (Phase 3b, Task 9). */
describe('distribution allocations (0042)', () => {
  let db: TestDb;
  let gz: string, wb: string, dist: string, funding: string, hh: string, ev: string, ev2: string, other: string;
  const U = '00000000-0000-0000-0000-000000000001';
  const api = (countries: string[]) => db.asRole('app_api', countries, U);
  const a = (text: string, params: unknown[] = [], user?: string) => admin(db.url, text, params, user);

  /** A collected recipient with one event of its own, as the collection service writes them. */
  const event = async (country: string, d: string, household: string) => {
    const p = (await a(`select id from persons where household_id = $1 limit 1`, [household]))[0]!.id;
    const item = (await a(`insert into distribution_items (distribution_id, kind, amount_minor) values ($1,'cash',10000) returning id`, [d]))[0]!.id;
    const station = (await a(`select id from distribution_stations where distribution_id = $1`, [d]))[0]!.id;
    const rec = (await a(`insert into distribution_recipients (country_id, distribution_id, household_id, station_id, status, via) values ($1,$2,$3,$4,'collected','listed') returning id`, [country, d, household, station]))[0]!.id;
    const col = (await a(`insert into collection_events (id, country_id, distribution_id, recipient_id, household_id, station_id, method, mode, device_time, late, collected_by_person_id)
      values (gen_random_uuid(),$1,$2,$3,$4,$5,'manual','online',now(),false,$6) returning id`, [country, d, rec, household, station, p], U))[0]!.id;
    return (await a(`insert into assistance_events (country_id, household_id, person_id, collected_by_person_id, program_id, type, method, amount_minor, currency, fund, funding_source,
        event_date, usd_per_unit, usd_amount_minor, distribution_id, flag_needs_review, source, collection_id, distribution_item_id)
      values ($1,$2,$3,$3,(select program_id from distributions where id = $4),'monthly_cash','cash',10000,'USD','sadaqah','pool','2031-01-10',1,10000,$4,false,'distribution',$5,$6) returning id`,
      [country, household, p, d, col, item], U))[0]!.id;
  };
  const alloc = (o: Record<string, unknown> = {}) => {
    const v: Record<string, unknown> = { country_id: gz, distribution_id: dist, run_no: 1, funding_id: funding, household_id: hh, event_id: ev, amount_minor: 10000, ...o };
    const cols = Object.keys(v);
    return a(`insert into distribution_allocations (${cols.join(',')}) values (${cols.map((_, i) => `$${i + 1}`).join(',')}) returning *`, Object.values(v));
  };

  beforeAll(async () => {
    db = await startTestDb();
    await db.migrate();
    gz = (await a(`select id from countries where code = 'GZ'`))[0]!.id;
    wb = (await a(`select id from countries where code = 'WB'`))[0]!.id;
    const program = (await a(`insert into programs (code, name_ar, name_en) values ('ORPH','y','Orphans') returning id`))[0]!.id;
    const loc = (await a(`insert into locations (country_id, name, address, map_url) values ($1,'Hall','S1','https://maps.google.com/?q=1') returning id`, [gz]))[0]!.id;
    dist = (await a(`insert into distributions (country_id, ref_code, program_id, title, date, location_id, fund_rule, currency)
      values ($1,'AL-1',$2,'W','2031-01-10',$3,'zakat_and_sadaqah','USD') returning id`, [gz, program, loc]))[0]!.id;
    other = (await a(`insert into distributions (country_id, ref_code, program_id, title, date, location_id, fund_rule, currency)
      values ($1,'AL-2',$2,'W','2031-01-10',$3,'zakat_and_sadaqah','USD') returning id`, [gz, program, loc]))[0]!.id;
    funding = (await a(`select id from distribution_funding where distribution_id = $1`, [dist]))[0]!.id;
    hh = (await a(`insert into households (country_id, status, intake_source, preferred_language) values ($1,'active','staff','ar') returning id`, [gz]))[0]!.id;
    await a(`insert into persons (country_id, household_id, role_in_household, name_en) values ($1,$2,'head','P')`, [gz, hh]);
    await a(`insert into users (id, email, name_en) values ($1, 'u@example.org', 'U') on conflict do nothing`, [U]);
    ev = await event(gz, dist, hh);
    ev2 = await event(gz, other, hh);
  });
  afterAll(() => db?.stop());

  it('forces RLS, audits, and grants app_api select and insert only', async () => {
    const [r] = await a(`select c.relrowsecurity rls, c.relforcerowsecurity f, exists (select 1 from pg_trigger t where t.tgrelid = c.oid and t.tgname = 'audit_row') audited
      from pg_class c where c.relname = 'distribution_allocations'`);
    expect(r).toEqual({ rls: true, f: true, audited: true });
    const g = await a(`select privilege_type from information_schema.role_table_grants where table_name = 'distribution_allocations' and grantee = 'app_api' order by 1`);
    expect(g.map((x) => x.privilege_type)).toEqual(['INSERT', 'SELECT']);
  });

  it('is insert and select only for app_api: update, delete and truncate are refused', async () => {
    const [row] = await alloc();
    expect((await sql`select 1 from distribution_allocations where id = ${row!.id}::uuid`.execute(api([gz]))).rows).toHaveLength(1);
    for (const stmt of [`update distribution_allocations set amount_minor = 1`, `delete from distribution_allocations`, `truncate distribution_allocations`]) {
      await expect(sql.raw(stmt).execute(api([gz]))).rejects.toThrow(/permission denied/);
    }
  });

  it('one row per event and run; a new run may place the same event again', async () => {
    await expect(alloc()).rejects.toThrow(/duplicate key/);
    await expect(alloc({ run_no: 2 })).resolves.toHaveLength(1);
    await expect(alloc({ run_no: 0, event_id: ev2 })).rejects.toThrow(/check/);
  });

  it('keeps an allocation inside its distribution: the funding and the event must belong to it', async () => {
    await expect(alloc({ run_no: 3, event_id: ev2 })).rejects.toThrow(/foreign key/);
    const otherFunding = (await a(`select id from distribution_funding where distribution_id = $1`, [other]))[0]!.id;
    await expect(alloc({ run_no: 3, funding_id: otherFunding })).rejects.toThrow(/foreign key/);
  });

  it('is scoped to the staff countries', async () => {
    expect((await sql`select 1 from distribution_allocations`.execute(api([wb]))).rows).toHaveLength(0);
    await expect(sql`insert into distribution_allocations (country_id, distribution_id, run_no, funding_id, household_id, event_id, amount_minor)
      values (${gz}::uuid, ${dist}::uuid, 9, ${funding}::uuid, ${hh}::uuid, ${ev}::uuid, 1)`.execute(api([wb]))).rejects.toThrow(/row-level security/);
  });
});
