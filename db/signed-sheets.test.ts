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

/** 0041: documents with a partner or distribution owner, and signed sheets (Phase 3b, Task 8). */
describe('signed sheets and document owners (0041)', () => {
  let db: TestDb;
  let gz: string, wb: string, program: string, loc: string, wbLoc: string, hh: string, person: string, sheetType: string, otherType: string;
  const U = '00000000-0000-0000-0000-000000000001';
  const api = (countries: string[]) => db.asRole('app_api', countries, U);
  const a = (text: string, params: unknown[] = []) => admin(db.url, text, params);
  let n = 0;

  const dist = async (country = gz) => (await a(`insert into distributions (country_id, ref_code, program_id, title, date, location_id, fund_rule, currency)
    values ($1,$2,$3,'W','2031-01-10',$4,'zakat_and_sadaqah','USD') returning *`, [country, `S-${n++}-${Math.random().toString(36).slice(2, 8)}`, program, country === gz ? loc : wbLoc]))[0]!;
  const doc = async (owner: Record<string, unknown>, o: Record<string, unknown> = {}) => {
    const v: Record<string, unknown> = { country_id: gz, document_type_id: sheetType, area: 'distribution', status: 'missing', ...owner, ...o };
    const cols = Object.keys(v);
    return (await a(`insert into documents (${cols.join(',')}) values (${cols.map((_, i) => `$${i + 1}`).join(',')}) returning *`, Object.values(v)))[0]!;
  };

  beforeAll(async () => {
    db = await startTestDb();
    await db.migrate();
    gz = (await a(`select id from countries where code = 'GZ'`))[0]!.id;
    wb = (await a(`select id from countries where code = 'WB'`))[0]!.id;
    program = (await a(`insert into programs (code, name_ar, name_en) values ('ORPH','y','Orphans') returning id`))[0]!.id;
    loc = (await a(`insert into locations (country_id, name, address, map_url) values ($1,'Hall','S1','https://maps.google.com/?q=1') returning id`, [gz]))[0]!.id;
    wbLoc = (await a(`insert into locations (country_id, name, address, map_url) values ($1,'Hall','S1','https://maps.google.com/?q=1') returning id`, [wb]))[0]!.id;
    hh = (await a(`insert into households (country_id, status, intake_source, preferred_language) values ($1,'active','staff','ar') returning id`, [gz]))[0]!.id;
    person = (await a(`insert into persons (country_id, household_id, role_in_household, name_en) values ($1,$2,'head','P') returning id`, [gz, hh]))[0]!.id;
    sheetType = (await a(`select id from document_types where area = 'distribution'`))[0]!.id;
    otherType = (await a(`select id from document_types where name_en = 'Other Document'`))[0]!.id;
    await a(`insert into users (id, email, name_en) values ($1, 'u@example.org', 'U') on conflict do nothing`, [U]);
  });
  afterAll(() => db?.stop());

  it('seeds one signed sheet type in the distribution area', async () => {
    const t = await a(`select name_en, area from document_types where area = 'distribution'`);
    expect(t).toEqual([{ name_en: 'Signed Sheet', area: 'distribution' }]);
  });

  it('requires exactly one owner, and keeps household and person together', async () => {
    const d = await dist();
    const p = (await a(`insert into partners (name, type) values ('P', 'charity') returning id`))[0]!;
    await doc({ household_id: hh, person_id: person, document_type_id: otherType, area: 'general' });
    await doc({ partner_id: p.id });
    await doc({ distribution_id: d.id });
    await expect(doc({})).rejects.toMatchObject({ code: '23514' });
    await expect(doc({ household_id: hh, person_id: person, partner_id: p.id })).rejects.toMatchObject({ code: '23514' });
    await expect(doc({ household_id: hh, distribution_id: d.id })).rejects.toMatchObject({ code: '23514' });
    await expect(doc({ household_id: hh })).rejects.toMatchObject({ code: '23514' });
  });

  it('scopes partner-owned and distribution-owned documents by country, and household documents still work', async () => {
    const d = await dist();
    const p = (await a(`insert into partners (name, type) values ('P2', 'charity') returning id`))[0]!;
    const dd = await doc({ distribution_id: d.id });
    const pd = await doc({ partner_id: p.id });
    const p2 = (await a(`insert into persons (country_id, household_id, role_in_household, name_en) values ($1,$2,'child','Q') returning id`, [gz, hh]))[0]!.id;
    const hd = await doc({ household_id: hh, person_id: p2, document_type_id: otherType, area: 'general' });
    const ids = async (c: string[]) => (await sql<Row>`select id from documents where id in (${sql.join([dd.id, pd.id, hd.id])})`.execute(api(c))).rows.map((r) => r.id).sort();
    expect(await ids([gz])).toEqual([dd.id, pd.id, hd.id].sort());
    expect(await ids([wb])).toEqual([]);
    expect(await ids([])).toEqual([]);
    // a country the caller does not have cannot receive a document, whatever the owner
    await expect(sql`insert into documents (country_id, partner_id, document_type_id, area, status)
      values (${wb}::uuid, ${p.id}::uuid, ${sheetType}::uuid, 'distribution', 'missing')`.execute(api([gz]))).rejects.toThrow(/row-level security/);
    // a distribution document must carry the distribution's own country
    await expect(doc({ distribution_id: d.id }, { country_id: wb })).rejects.toMatchObject({ code: '23503' });
    await sql`insert into documents (country_id, partner_id, document_type_id, area, status)
      values (${gz}::uuid, ${p.id}::uuid, ${sheetType}::uuid, 'distribution', 'missing')`.execute(api([gz]));
  });

  it('attaches only the distribution\'s own documents; several per distribution; removal keeps the row', async () => {
    const d = await dist();
    const other = await dist();
    const a1 = await doc({ distribution_id: d.id });
    const a2 = await doc({ distribution_id: d.id });
    const foreign = await doc({ distribution_id: other.id });
    const ins = (docId: string, dId = d.id) => sql`insert into signed_sheets (country_id, distribution_id, document_id) values (${gz}::uuid, ${dId}::uuid, ${docId}::uuid)`.execute(api([gz]));
    await ins(a1.id);
    await ins(a2.id);
    await expect(ins(foreign.id)).rejects.toThrow(/foreign key/);
    await expect(ins(a1.id)).rejects.toThrow(/unique|duplicate/);
    const s = (await sql<Row>`select id from signed_sheets where document_id = ${a1.id}::uuid`.execute(api([gz]))).rows[0]!;
    await sql`update signed_sheets set removed_at = now(), removed_by = ${U}::uuid where id = ${s.id}::uuid`.execute(api([gz]));
    expect((await sql<Row>`select id from documents where id = ${a1.id}::uuid`.execute(api([gz]))).rows).toHaveLength(1);
    // removal is final
    await expect(sql`update signed_sheets set removed_at = null, removed_by = null where id = ${s.id}::uuid`.execute(api([gz]))).rejects.toThrow(/cannot change/);
  });

  it('gives app_api no update on document_id and no delete, and scopes sheets by country', async () => {
    const d = await dist();
    const x = await doc({ distribution_id: d.id });
    const y = await doc({ distribution_id: d.id });
    await sql`insert into signed_sheets (country_id, distribution_id, document_id) values (${gz}::uuid, ${d.id}::uuid, ${x.id}::uuid)`.execute(api([gz]));
    await expect(sql`update signed_sheets set document_id = ${y.id}::uuid where document_id = ${x.id}::uuid`.execute(api([gz]))).rejects.toThrow(/permission denied/);
    await expect(sql`update signed_sheets set attached_by = ${U}::uuid`.execute(api([gz]))).rejects.toThrow(/permission denied/);
    await expect(sql`delete from signed_sheets`.execute(api([gz]))).rejects.toThrow(/permission denied/);
    await expect(sql`select 1 from signed_sheets`.execute(db.asRole('app_worker'))).rejects.toThrow(/permission denied/);
    expect((await sql<Row>`select id from signed_sheets where document_id = ${x.id}::uuid`.execute(api([wb]))).rows).toHaveLength(0);
    await expect(sql`insert into signed_sheets (country_id, distribution_id, document_id) values (${wb}::uuid, ${d.id}::uuid, ${y.id}::uuid)`.execute(api([wb]))).rejects.toThrow(/foreign key/);
  });

  it('audits signed sheets', async () => {
    const d = await dist();
    const x = await doc({ distribution_id: d.id });
    await sql`insert into signed_sheets (country_id, distribution_id, document_id) values (${gz}::uuid, ${d.id}::uuid, ${x.id}::uuid)`.execute(api([gz]));
    const rows = await a(`select action from audit_log where table_name = 'signed_sheets' and after ->> 'document_id' = $1`, [x.id]);
    expect(rows.map((r) => r.action)).toEqual(['INSERT']);
  });
});
