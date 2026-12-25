import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { sql } from 'kysely';
import { startTestDb, type TestDb } from '@bms/test-db';

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

async function admin<T extends pg.QueryResultRow>(url: string, text: string, params: unknown[] = []): Promise<T[]> {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try {
    return (await c.query<T>(text, params)).rows;
  } finally {
    await c.end();
  }
}

describe('families schema', () => {
  let db: TestDb;
  let gz: string, wb: string, eg: string;
  const hh: Record<string, string> = {};

  const addHousehold = async (country: string) =>
    (await admin<Row>(db.url, `insert into households (country_id, status, intake_source, preferred_language) values ($1,'draft','staff','ar') returning id`, [country]))[0]!.id as string;

  beforeAll(async () => {
    db = await startTestDb();
    await db.migrate();
    const c = await admin<Row>(db.url, `select id, code from countries where code in ('GZ','WB','EG')`);
    const id = (code: string) => c.find((r) => r.code === code)!.id as string;
    [gz, wb, eg] = [id('GZ'), id('WB'), id('EG')];
    for (const [k, cid] of [['gz', gz], ['wb', wb], ['eg', eg]] as const) {
      hh[k] = await addHousehold(cid);
      await admin(db.url, `insert into persons (country_id, household_id, role_in_household, name_en) values ($1,$2,'head',$3)`, [cid, hh[k], `P-${k}`]);
    }
  });
  afterAll(async () => {
    await db.stop();
  });

  it('RLS: GZ user sees GZ persons only; GZ+WB sees both, not EG', async () => {
    const one = await sql<Row>`select country_id from persons`.execute(db.asRole('app_api', [gz]));
    expect(one.rows.map((r) => r.country_id)).toEqual([gz]);
    const two = await sql<Row>`select country_id from persons`.execute(db.asRole('app_api', [gz, wb]));
    expect(two.rows.map((r) => r.country_id).sort()).toEqual([gz, wb].sort());
    const hs = await sql<Row>`select country_id from households`.execute(db.asRole('app_api', [gz, wb]));
    expect(hs.rows.map((r) => r.country_id)).not.toContain(eg);
  });

  it('app_api cannot delete from any families table', async () => {
    const api = db.asRole('app_api', [gz]);
    for (const t of ['households', 'persons', 'person_relations', 'household_links', 'phone_numbers', 'person_contacts', 'case_notes']) {
      await expect(sql`delete from ${sql.table(t)}`.execute(api)).rejects.toThrow(/permission denied/);
    }
  });

  it('app_worker has no access', async () => {
    const w = db.asRole('app_worker', [gz]);
    await expect(sql`select 1 from persons`.execute(w)).rejects.toThrow(/permission denied/);
  });

  it('name_search is the normalized name', async () => {
    const api = db.asRole('app_api', [gz]);
    await sql`insert into persons (country_id, household_id, role_in_household, name_ar) values (${gz}, ${hh.gz}, 'child', 'عبد الله')`.execute(api);
    const r = await sql<Row>`select name_search = app.normalize_name('عبدالله') as ok from persons where name_ar = 'عبد الله'`.execute(api);
    expect(r.rows[0]!.ok).toBe(true);
  });

  it('household_ids_by_name: every query word matches a name word in either language, inside the session scope, for app_api only', async () => {
    const h1 = await addHousehold(gz);
    await admin(db.url, `insert into persons (country_id, household_id, role_in_household, name_ar, name_en) values ($1,$2,'head','محمد أحمد النجار','Mohammed Ahmad Al-Najjar')`, [gz, h1]);
    const byName = async (role: 'app_api' | 'app_worker', countries: string[], country: string, q: string) =>
      (await sql<{ id: string }>`select app.household_ids_by_name(${country}::uuid, ${q}) as id`.execute(db.asRole(role, countries))).rows.map((r) => r.id);
    // a word under 2 characters is dropped (an initial), so the other words still decide
    for (const q of ['النجار', 'محمد', 'محمد أحمد النجار', 'محمد النجار', 'احمد', 'al-najjar', 'Mohammed Najjar', 'M Najjar', 'محمد ع النجار', 'M. A. Al-Najjar']) {
      expect(await byName('app_api', [gz], gz, q), q).toEqual([h1]);
    }
    // nothing of 2+ characters, a 2-letter fragment, a missing word, and (documented in 0026) no prefix match for a half-typed word
    for (const q of ['', '  ', '-', 'م', 'م ع', 'M A', 'مح', 'محمد حمدان', 'زينب', 'محمد الن', 'محمد النج', 'Mohammed Naj']) {
      expect(await byName('app_api', [gz], gz, q), q).toEqual([]);
    }
    // the threshold is pinned on the function: a session setting changes nothing
    const strict = db.asRole('app_api', [gz]);
    await sql`set pg_trgm.strict_word_similarity_threshold = 0.99`.execute(strict);
    expect((await sql<{ id: string }>`select app.household_ids_by_name(${gz}::uuid, 'Mohamed Najjar') as id`.execute(strict)).rows.map((r) => r.id)).toEqual([h1]);
    await sql`set pg_trgm.strict_word_similarity_threshold = 0.01`.execute(strict);
    expect((await sql<{ id: string }>`select app.household_ids_by_name(${gz}::uuid, 'زينب') as id`.execute(strict)).rows).toEqual([]);
    expect(await byName('app_api', [wb], gz, 'النجار')).toEqual([]); // GZ is not in the session scope
    expect(await byName('app_api', [gz, wb], wb, 'النجار')).toEqual([]); // the country argument bounds the persons
    await expect(byName('app_worker', [gz], gz, 'النجار')).rejects.toThrow(/permission denied/);
  });

  it('households.head_sort_name follows the earliest head: insert, rename, role swap, no head, as app_api', async () => {
    const api = db.asRole('app_api', [gz]);
    const h1 = await addHousehold(gz);
    const sortName = async () => (await admin<Row>(db.url, `select head_sort_name from households where id = $1`, [h1]))[0]!.head_sort_name as string | null;
    const add = async (role: string, ar: string | null, en: string | null) =>
      (await sql<Row>`insert into persons (country_id, household_id, role_in_household, name_ar, name_en) values (${gz}, ${h1}, ${role}, ${ar}, ${en}) returning id`.execute(api)).rows[0]!.id as string;
    expect(await sortName()).toBeNull();
    const spouse = await add('spouse', 'زوجة', null);
    expect(await sortName()).toBeNull(); // no head yet
    const head = await add('head', null, 'English Head');
    expect(await sortName()).toBe('English Head'); // no Arabic name: the English one
    await sql`update persons set name_ar = 'رب الأسرة' where id = ${head}::uuid`.execute(api);
    expect(await sortName()).toBe('رب الأسرة'); // the Arabic name first
    await sql`update persons set role_in_household = 'other_adult' where id = ${head}::uuid`.execute(api);
    expect(await sortName()).toBeNull();
    await sql`update persons set role_in_household = 'head' where id = ${spouse}::uuid`.execute(api);
    expect(await sortName()).toBe('زوجة');
    await sql`update persons set role_in_household = 'head' where id = ${head}::uuid`.execute(api); // two heads: the earliest counts
    expect(await sortName()).toBe('زوجة');
    await sql`update persons set name_ar = 'زوجة ثانية' where id = ${spouse}::uuid`.execute(api);
    expect(await sortName()).toBe('زوجة ثانية');
    // a name change of someone who is not a head changes nothing, and writes no households audit row
    const before = await admin<Row>(db.url, `select count(*)::int n from audit_log where table_name = 'households' and row_id = $1`, [h1]);
    const kid = await add('child', 'طفل', null);
    await sql`update persons set name_ar = 'طفل آخر' where id = ${kid}::uuid`.execute(api);
    const after = await admin<Row>(db.url, `select count(*)::int n from audit_log where table_name = 'households' and row_id = $1`, [h1]);
    expect(after[0]!.n).toBe(before[0]!.n);
    expect(await sortName()).toBe('زوجة ثانية');
  });

  it('the household list has its indexes: name order per country and per status, and a partial index on heads', async () => {
    const r = await admin<Row>(db.url, `select indexname, indexdef from pg_indexes where indexname in ('households_list', 'households_list_status', 'persons_head')`);
    const def = Object.fromEntries(r.map((x) => [x.indexname, x.indexdef as string]));
    expect(def.households_list).toMatch(/\(country_id, head_sort_name COLLATE "ar-x-icu", id\)/);
    expect(def.households_list_status).toMatch(/\(country_id, status, head_sort_name COLLATE "ar-x-icu", id\)/);
    expect(def.persons_head).toMatch(/\(country_id, household_id, created_at, id\) WHERE \(role_in_household = 'head'::text\)/);
  });

  it('requires at least one name', async () => {
    const api = db.asRole('app_api', [gz]);
    await expect(
      sql`insert into persons (country_id, household_id, role_in_household) values (${gz}, ${hh.gz}, 'child')`.execute(api),
    ).rejects.toThrow(/check constraint/);
  });

  it('check lists reject unknown values', async () => {
    const api = db.asRole('app_api', [gz]);
    await expect(
      sql`insert into households (country_id, status, intake_source, preferred_language) values (${gz}, 'bogus', 'staff', 'ar')`.execute(api),
    ).rejects.toThrow(/check constraint/);
  });

  it('next_ref_code counts per country', async () => {
    const api = db.asRole('app_api', [gz, eg]);
    const next = async (c: string) => (await sql<{ c: string }>`select app.next_ref_code(${c}::uuid) as c`.execute(api)).rows[0]!.c;
    expect(await next(gz)).toBe('TP-GZ-00001');
    expect(await next(gz)).toBe('TP-GZ-00002');
    expect(await next(eg)).toBe('TP-EG-00001');
    await expect(sql`select app.next_ref_code(${gz}::uuid)`.execute(db.asRole('app_worker'))).rejects.toThrow(/permission denied/);
  });

  it('next_ref_code refuses a country outside the session scope and leaves the counter alone', async () => {
    const counter = async () =>
      (await admin<Row>(db.url, `select next from ref_code_counters where country_id = $1`, [eg])).map((r) => r.next);
    const before = await counter();
    const gzOnly = db.asRole('app_api', [gz]);
    await expect(sql`select app.next_ref_code(${eg}::uuid)`.execute(gzOnly)).rejects.toMatchObject({
      code: '42501',
      message: expect.stringContaining('country not in session scope'),
    });
    await expect(sql`select app.next_ref_code(${eg}::uuid)`.execute(db.asRole('app_api'))).rejects.toMatchObject({ code: '42501' });
    expect(await counter()).toEqual(before);
  });

  it('audit of a person insert hides id_number_enc and id_hmac values', async () => {
    const api = db.asRole('app_api', [gz]);
    const p = await sql<Row>`insert into persons (country_id, household_id, role_in_household, name_en, id_number_enc, id_last4, id_hmac)
      values (${gz}, ${hh.gz}, 'spouse', 'Audit Probe', '\\xdeadbeef'::bytea, '1234', '\\xcafebabe'::bytea) returning id`.execute(api);
    const rows = await admin<Row>(db.url, `select * from audit_log where table_name='persons' and row_id=$1`, [p.rows[0]!.id]);
    expect(rows).toHaveLength(1);
    const a = rows[0]!;
    expect(a.changed_fields).toContain('id_number_enc');
    expect(a.changed_fields).toContain('id_hmac');
    expect(a.after).not.toHaveProperty('id_number_enc');
    expect(a.after).not.toHaveProperty('id_hmac');
    expect(JSON.stringify(a)).not.toMatch(/deadbeef|3q2\+7w|cafebabe|yv66vg/i);
  });

  it('phone_numbers is global: select and insert, no delete, unique e164', async () => {
    const api = db.asRole('app_api', [gz]);
    await sql`insert into phone_numbers (e164) values ('+970599000001')`.execute(api);
    await expect(sql`insert into phone_numbers (e164) values ('+970599000001')`.execute(api)).rejects.toThrow(/unique/);
    const other = await sql<Row>`select e164 from phone_numbers where e164 <> 'removed'`.execute(db.asRole('app_api', [eg])); // 'removed': the placeholder of deleted families (0118)
    expect(other.rows).toHaveLength(1);
  });

  it('every families table is audited', async () => {
    const r = await admin<Row>(
      db.url,
      `select c.relname from pg_trigger t join pg_class c on c.oid = t.tgrelid where t.tgname = 'audit_row' and c.relname = any($1)`,
      [['households', 'persons', 'person_relations', 'household_links', 'phone_numbers', 'person_contacts', 'case_notes']],
    );
    expect(r).toHaveLength(7);
  });

  it('I1: a child row cannot reference a parent in another country (composite FKs)', async () => {
    const api = db.asRole('app_api', [gz, eg]);
    const egPerson = (await admin<Row>(db.url, `select id from persons where household_id = $1 limit 1`, [hh.eg]))[0]!.id as string;
    const gzPerson = (await admin<Row>(db.url, `select id from persons where household_id = $1 limit 1`, [hh.gz]))[0]!.id as string;
    const fk = /foreign key constraint/;
    await expect(sql`insert into persons (country_id, household_id, role_in_household, name_en) values (${gz}, ${hh.eg}, 'child', 'X')`.execute(api)).rejects.toThrow(fk);
    await expect(sql`insert into person_relations (country_id, person_id, related_person_id, relation) values (${gz}, ${gzPerson}, ${egPerson}, 'father')`.execute(api)).rejects.toThrow(fk);
    await expect(sql`insert into household_links (country_id, household_id, linked_household_id, reason) values (${gz}, ${hh.gz}, ${hh.eg}, 'relative')`.execute(api)).rejects.toThrow(fk);
    await expect(sql`insert into person_contacts (country_id, person_id, contact_role) values (${gz}, ${egPerson}, 'own')`.execute(api)).rejects.toThrow(fk);
    await expect(sql`insert into case_notes (country_id, household_id, body) values (${gz}, ${hh.eg}, 'n')`.execute(api)).rejects.toThrow(fk);
    // the same insert inside one country works
    await sql`insert into household_links (country_id, household_id, linked_household_id, reason) values (${gz}, ${hh.gz}, ${hh.gz}, 'relative')`.execute(api);
    // tables from later migrations (owner connection: RLS aside, the key alone refuses it)
    await expect(admin(db.url, `insert into zakat_assessments (country_id, person_id, answers, outcome, change_reason_kind) values ($1, $2, '{}', 'needs_review', 'change')`, [gz, egPerson])).rejects.toThrow(fk);
    await expect(admin(db.url, `insert into review_items (country_id, kind, household_id) values ($1, 'application', $2)`, [gz, hh.eg])).rejects.toThrow(fk);
    await expect(admin(db.url, `insert into medical_needs (country_id, person_id) values ($1, $2)`, [gz, egPerson])).rejects.toThrow(fk);
    await expect(admin(db.url, `insert into wakalah_authorizations (country_id, person_id, signed_by_person_id, scopes, wording_version, consent_method, staff_user_id) values ($1, $2, $2, '{rent}', 'v1', 'signature', gen_random_uuid())`, [gz, egPerson])).rejects.toThrow(fk);
  });

  it('has one ref_code index (the unique one) and indexes on related_person_id and linked_household_id', async () => {
    const r = await admin<Row>(db.url, `select indexname from pg_indexes where tablename in ('households', 'person_relations', 'household_links')`);
    const names = r.map((x) => x.indexname as string);
    expect(names).not.toContain('households_ref_code');
    expect(names).toEqual(expect.arrayContaining(['person_relations_related', 'household_links_linked']));
  });
});
