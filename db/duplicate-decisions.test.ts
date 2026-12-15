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

/** 0043: duplicate decisions, override acknowledgements and the fraud flag (Phase 3b, Task 10). */
describe('duplicate decisions (0043)', () => {
  let db: TestDb;
  let gz: string, wb: string, program: string, loc: string;
  const MAKER = '00000000-0000-0000-0000-000000000001';
  const DECIDER = '00000000-0000-0000-0000-000000000002';
  const api = (countries: string[], user = DECIDER) => db.asRole('app_api', countries, user);
  const a = (text: string, params: unknown[] = []) => admin(db.url, text, params);
  let n = 0;

  async function dup(duplicate = true): Promise<{ coll: string; hh: string; rec: string }> {
    const d = (await a(`insert into distributions (country_id, ref_code, program_id, title, date, location_id, fund_rule, currency)
      values ($1,$2,$3,'W','2031-01-10',$4,'zakat_and_sadaqah','USD') returning id`, [gz, `D-${n++}-${Math.random().toString(36).slice(2, 8)}`, program, loc]))[0]!;
    const hh = (await a(`insert into households (country_id, status, intake_source, preferred_language) values ($1,'active','staff','ar') returning id`, [gz]))[0]!.id;
    const p = (await a(`insert into persons (country_id, household_id, role_in_household, name_en) values ($1,$2,'head','P') returning id`, [gz, hh]))[0]!.id;
    const rec = (await a(`insert into distribution_recipients (country_id, distribution_id, household_id) values ($1,$2,$3) returning id, station_id`, [gz, d.id, hh]))[0]!;
    const coll = (await a(`insert into collection_events (id, country_id, distribution_id, recipient_id, household_id, station_id, method, mode, staff_user_id, device_time, late, duplicate, override_reason, collected_by_person_id)
      values (gen_random_uuid(),$1,$2,$3,$4,$5,'manual','online',$6,'2031-01-10T10:00:00Z',false,$7,$8,$9) returning id`,
      [gz, d.id, rec.id, hh, rec.station_id, MAKER, duplicate, duplicate ? 'because' : null, p]))[0]!;
    return { coll: coll.id, hh, rec: rec.id };
  }
  const decide = (coll: string, v: Record<string, unknown>, countries = [gz]) => {
    const row: Record<string, unknown> = { country_id: gz, collection_id: coll, outcome: 'keep_as_recorded', ...v };
    const cols = Object.keys(row);
    return sql.raw(`insert into duplicate_decisions (${cols.join(',')}) values (${cols.map((c) => (row[c] === null ? 'null' : `'${row[c]}'`)).join(',')})`).execute(api(countries));
  };

  beforeAll(async () => {
    db = await startTestDb();
    await db.migrate();
    gz = (await a(`select id from countries where code = 'GZ'`))[0]!.id;
    wb = (await a(`select id from countries where code = 'WB'`))[0]!.id;
    program = (await a(`insert into programs (code, name_ar, name_en) values ('ORPH','y','Orphans') returning id`))[0]!.id;
    loc = (await a(`insert into locations (country_id, name, address, map_url) values ($1,'Hall','S1','https://maps.google.com/?q=1') returning id`, [gz]))[0]!.id;
    for (const u of [MAKER, DECIDER]) await a(`insert into users (id, email, name_en) values ($1, $2, 'U') on conflict do nothing`, [u, `${u}@example.org`]);
  });
  afterAll(() => db?.stop());

  it('stores one decision per duplicate, with the outcome and reason checks', async () => {
    const d = await dup();
    await expect(decide(d.coll, { outcome: 'wrong' })).rejects.toMatchObject({ code: '23514' });
    await expect(decide(d.coll, { outcome: 'reverse' })).rejects.toMatchObject({ code: '23514' });
    await expect(decide(d.coll, { outcome: 'reverse', reason: 'because' })).rejects.toMatchObject({ code: '23514' });
    await expect(decide(d.coll, { outcome: 'reverse', reason: 'other' })).rejects.toMatchObject({ code: '23514' });
    await expect(decide(d.coll, { outcome: 'reverse', reason: 'other', note: 'abc' })).rejects.toMatchObject({ code: '23514' });
    await decide(d.coll, { outcome: 'keep_as_recorded' });
    await expect(decide(d.coll, { outcome: 'keep_as_recorded' })).rejects.toMatchObject({ code: '23505' });
    const e = await dup();
    await decide(e.coll, { outcome: 'move_to_sadaqah', reason: 'staff_error' });
    const f = await dup();
    await decide(f.coll, { outcome: 'reverse', reason: 'other', note: 'a fuller note' });
    expect((await a(`select count(*)::int n from duplicate_decisions`))[0]!.n).toBe(3);
  });

  it('refuses a decision by the staff member who made the override, and one on a collection that is not a duplicate', async () => {
    const d = await dup();
    await expect(sql`insert into duplicate_decisions (country_id, collection_id, outcome) values (${gz}::uuid, ${d.coll}::uuid, 'keep_as_recorded')`.execute(api([gz], MAKER)))
      .rejects.toMatchObject({ code: 'BR403' });
    const first = await dup(false);
    await expect(decide(first.coll, {})).rejects.toMatchObject({ code: 'BR409' });
  });

  it('takes decided_by from the session, so a forged value neither sidesteps own_entry nor names someone else', async () => {
    const d = await dup();
    await expect(sql.raw(`insert into duplicate_decisions (country_id, collection_id, outcome, decided_by) values ('${gz}', '${d.coll}', 'keep_as_recorded', '${DECIDER}')`).execute(api([gz], MAKER)))
      .rejects.toMatchObject({ code: 'BR403' });
    await decide(d.coll, { decided_by: MAKER });
    expect((await a(`select decided_by from duplicate_decisions where collection_id = $1`, [d.coll]))[0]!.decided_by).toBe(DECIDER);
  });

  it('is add-only, scoped by country, and audited', async () => {
    const d = await dup();
    await decide(d.coll, {});
    for (const t of ['duplicate_decisions', 'override_acks']) {
      await expect(sql.raw(`update ${t} set country_id = country_id`).execute(api([gz]))).rejects.toThrow(/permission denied/);
      await expect(sql.raw(`delete from ${t}`).execute(api([gz]))).rejects.toThrow(/permission denied/);
      await expect(sql.raw(`truncate ${t}`).execute(api([gz]))).rejects.toThrow(/permission denied/);
    }
    await expect(a(`update duplicate_decisions set note = 'x'`)).rejects.toMatchObject({ code: '42501' });
    const seen = await sql<{ n: string }>`select count(*)::text n from duplicate_decisions`.execute(api([wb]));
    expect(seen.rows[0]!.n).toBe('0');
    expect((await a(`select count(*)::int n from audit_log where table_name = 'duplicate_decisions' and action = 'INSERT'`))[0]!.n).toBeGreaterThan(0);
  });

  it('acknowledges an override recipient once', async () => {
    const d = await dup();
    await sql`insert into override_acks (country_id, recipient_id) values (${gz}::uuid, ${d.rec}::uuid)`.execute(api([gz]));
    await expect(sql`insert into override_acks (country_id, recipient_id) values (${gz}::uuid, ${d.rec}::uuid)`.execute(api([gz]))).rejects.toMatchObject({ code: '23505' });
    const e = await dup();
    await expect(sql`insert into override_acks (country_id, recipient_id) values (${wb}::uuid, ${e.rec}::uuid)`.execute(api([wb]))).rejects.toMatchObject({ code: '23503' });
  });

  it('sets flagged_fraud_at once, only through the definer, only inside the countries', async () => {
    const d = await dup();
    await expect(sql`update households set flagged_fraud_at = now() where id = ${d.hh}::uuid`.execute(api([gz]))).rejects.toMatchObject({ code: '42501' });
    await expect(sql`select set_config('app.fraud_flag', 'on', true), (select 1)`.execute(api([gz]))).resolves.toBeDefined();
    await expect(sql`select app.flag_household_fraud(${d.hh}::uuid)`.execute(api([wb]))).rejects.toThrow(/not found/);
    expect((await sql<{ r: boolean }>`select app.flag_household_fraud(${d.hh}::uuid) as r`.execute(api([gz]))).rows[0]!.r).toBe(true);
    const at = (await a(`select flagged_fraud_at from households where id = $1`, [d.hh]))[0]!.flagged_fraud_at;
    expect(at).not.toBeNull();
    expect((await sql<{ r: boolean }>`select app.flag_household_fraud(${d.hh}::uuid) as r`.execute(api([gz]))).rows[0]!.r).toBe(false);
    expect((await a(`select flagged_fraud_at from households where id = $1`, [d.hh]))[0]!.flagged_fraud_at).toEqual(at);
  });
});
