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

/** 0036: locations, partners, partner documents and program funders (Phase 3b, Task 2). */
describe('locations and partners schema (0036)', () => {
  let db: TestDb;
  let gz: string, wb: string, program: string, doc: string;
  const U = '00000000-0000-0000-0000-000000000001';
  const api = (countries: string[]) => db.asRole('app_api', countries, U);
  const partner = async (over: Record<string, unknown> = {}) => {
    const v: Record<string, unknown> = { name: `P-${Math.random()}`, type: 'charity', ...over };
    const cols = Object.keys(v);
    return (await admin(db.url, `insert into partners (${cols.join(',')}) values (${cols.map((_, i) => `$${i + 1}`).join(',')}) returning *`, Object.values(v)))[0]!;
  };

  beforeAll(async () => {
    db = await startTestDb();
    await db.migrate();
    gz = (await admin(db.url, `select id from countries where code = 'GZ'`))[0]!.id;
    wb = (await admin(db.url, `select id from countries where code = 'WB'`))[0]!.id;
    program = (await admin(db.url, `insert into programs (code, name_ar, name_en) values ('ORPH','y','Orphans') returning id`))[0]!.id;
    const hh = (await admin(db.url, `insert into households (country_id, status, intake_source, preferred_language) values ($1,'active','staff','ar') returning id`, [gz]))[0]!.id;
    const p = (await admin(db.url, `insert into persons (country_id, household_id, role_in_household, name_en) values ($1,$2,'head','P') returning id`, [gz, hh]))[0]!.id;
    const t = (await admin(db.url, `select id from document_types where name_en = 'MOU'`))[0]!.id;
    doc = (await admin(db.url, `insert into documents (country_id, household_id, person_id, document_type_id, area, status) values ($1,$2,$3,$4,'general','missing') returning id`, [gz, hh, p, t]))[0]!.id;
  });
  afterAll(() => db?.stop());

  it('keeps locations in their country', async () => {
    await sql`insert into locations (country_id, name, address, map_url) values (${gz}::uuid, 'Hall', 'Street 1', 'https://maps.google.com/?q=1,2')`.execute(api([gz]));
    await expect(sql`insert into locations (country_id, name, address, map_url) values (${wb}::uuid, 'Hall', 'Street 1', 'https://maps.google.com/?q=1,2')`.execute(api([gz]))).rejects.toThrow(/row-level security/);
    await admin(db.url, `insert into locations (country_id, name, address, map_url) values ($1, 'WB hall', 'Road 2', 'https://maps.google.com/?q=3,4')`, [wb]);
    expect((await sql<Row>`select name from locations`.execute(api([gz]))).rows.map((r) => r.name)).toEqual(['Hall']);
    expect((await sql<Row>`select name from locations`.execute(api([gz, wb]))).rows).toHaveLength(2);
    await expect(admin(db.url, `insert into locations (country_id, name, address, map_url) values ($1, 'x', 'y', 'http://maps.google.com/')`, [gz])).rejects.toMatchObject({ code: '23514' });
  });

  it('gives app_api no removal rights on locations and partners, and nothing to the worker', async () => {
    await expect(sql`delete from locations`.execute(api([gz]))).rejects.toThrow(/permission denied/);
    await expect(sql`delete from partners`.execute(api([gz]))).rejects.toThrow(/permission denied/);
    await expect(sql`select 1 from partners`.execute(db.asRole('app_worker'))).rejects.toThrow(/permission denied/);
  });

  it('reads a partner row from both countries and from none without a scope', async () => {
    const p = await partner({ name: 'Shared' });
    for (const c of [gz, wb]) {
      expect((await sql<Row>`select id from partners where id = ${p.id}::uuid`.execute(api([c]))).rows).toHaveLength(1);
    }
    expect((await sql<Row>`select id from partners where id = ${p.id}::uuid`.execute(api([]))).rows).toHaveLength(0);
    await expect(sql`insert into partners (name, type) values ('N', 'charity')`.execute(api([]))).rejects.toThrow(/row-level security/);
    await sql`update partners set name = 'Shared 2' where id = ${p.id}::uuid`.execute(api([wb]));
  });

  it('refuses an active partner with a missing field, even for the owner', async () => {
    await expect(partner({ status: 'active', name: 'Incomplete' })).rejects.toMatchObject({ code: '23514' });
    await partner({
      status: 'active', name: 'Complete', country: 'EG', address: 'A', contact_name: 'C', contact_email: 'c@example.org', contact_phone: '1',
    });
  });

  it('flips documents only through app.activate_partner_document, in one call', async () => {
    const p = await partner();
    const call = (d = doc) => sql<Row>`select app.activate_partner_document(${p.id}::uuid, 'mou', ${d}::uuid, '2031-01-01'::date) as id`.execute(api([gz]));
    const first = (await call()).rows[0]!.id;
    const second = (await call()).rows[0]!.id;
    const rows = (await sql<Row>`select id, state from partner_documents where partner_id = ${p.id}::uuid order by created_at, id`.execute(api([gz]))).rows;
    expect(rows.find((r) => r.id === first)!.state).toBe('previous');
    expect(rows.find((r) => r.id === second)!.state).toBe('active');
    await expect(sql`update partner_documents set state = 'active'`.execute(api([gz]))).rejects.toThrow(/permission denied/);
    await expect(sql`delete from partner_documents`.execute(api([gz]))).rejects.toThrow(/permission denied/);
    await expect(admin(db.url, `insert into partner_documents (partner_id, doc_type, document_id) values ($1, 'mou', $2)`, [p.id, doc])).rejects.toMatchObject({ code: '23505' });
    await expect(sql`select app.activate_partner_document(${p.id}::uuid, 'mou', ${doc}::uuid, null)`.execute(api([]))).rejects.toThrow(/not in your countries|permission/);
    // another type is a separate slot
    await sql`select app.activate_partner_document(${p.id}::uuid, 'charity_status', ${doc}::uuid, null)`.execute(api([gz]));
  });

  it('links a partner to a program once, and lets the set be replaced', async () => {
    const p = await partner();
    await sql`insert into program_partners (program_id, partner_id) values (${program}::uuid, ${p.id}::uuid)`.execute(api([gz]));
    await expect(sql`insert into program_partners (program_id, partner_id) values (${program}::uuid, ${p.id}::uuid)`.execute(api([gz]))).rejects.toThrow(/duplicate key/);
    await sql`delete from program_partners where program_id = ${program}::uuid`.execute(api([gz]));
  });

  it('has RLS forced and the audit trigger on every new table', async () => {
    const tables = ['locations', 'partners', 'partner_documents', 'program_partners'];
    const rows = await admin(db.url, `select c.relname, c.relrowsecurity rls, c.relforcerowsecurity force,
        exists (select 1 from pg_trigger t where t.tgrelid = c.oid and t.tgname = 'audit_row') audited
      from pg_class c where c.relnamespace = 'public'::regnamespace and c.relname = any($1) order by 1`, [tables]);
    expect(rows).toEqual(tables.slice().sort().map((relname) => ({ relname, rls: true, force: true, audited: true })));
    const audit = await admin(db.url, `select count(*)::int n from audit_log where table_name = 'partners'`);
    expect(audit[0]!.n).toBeGreaterThan(0);
  });
});
