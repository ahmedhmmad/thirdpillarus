import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { sql } from 'kysely';
import { startTestDb, type TestDb } from '@bms/test-db';
import { commitImport, markImportFailed } from './import-commit';

describe('import commit job', () => {
  let tdb: TestDb;
  let db: ReturnType<TestDb['asRole']>;
  let gz: string;
  let eg: string;
  let user: string;

  const admin = async <T extends pg.QueryResultRow>(text: string, params: unknown[] = []) => {
    const c = new pg.Client({ connectionString: tdb.url });
    await c.connect();
    try {
      return (await c.query<T>(text, params)).rows;
    } finally {
      await c.end();
    }
  };
  const person = (head: boolean, name: string, extra: Record<string, unknown> = {}) => ({
    householdKey: 'H', isHead: head, nameAr: null, nameEn: name, dob: head ? '1980-01-01' : '2015-01-01', gender: null, phone: null, relation: null, programCodes: [], status: 'current', ...extra,
  });
  /** A validated batch; `requested` false leaves commit_requested_at unset, as if no API request had queued it. */
  async function batch(country: string, rows: Array<{ key: string; raw: object; status?: string; sealed?: boolean }>, o: { requested?: boolean; mapping?: object } = {}) {
    const [b] = await admin<{ id: string }>(
      `insert into import_batches (country_id, file_name, sha256, mapping, status, row_count, commit_requested_at, commit_requested_by)
       values ($1, 'f.csv', 'x', $2::jsonb, 'validated', $3, $4, $5) returning id`,
      [country, JSON.stringify(o.mapping ?? { columns: {}, includeDuplicates: false }), rows.length, o.requested === false ? null : new Date(), o.requested === false ? null : user],
    );
    let n = 1;
    for (const r of rows) {
      n += 1;
      await admin(
        `insert into import_rows (batch_id, country_id, row_number, household_key, raw, status, person_id, id_enc, id_last4, id_hmac)
         values ($1,$2,$3,$4,$5::jsonb,$6, gen_random_uuid(), $7, $8, $9)`,
        [b!.id, country, n, r.key, JSON.stringify(r.raw), r.status ?? 'ok', r.sealed ? Buffer.from('sealed-bytes') : null, r.sealed ? '4567' : null, r.sealed ? Buffer.from('hmac-bytes') : null],
      );
    }
    return b!.id;
  }

  beforeAll(async () => {
    tdb = await startTestDb();
    await tdb.migrate();
    db = tdb.asRole('app_worker'); // no country session at all, as in production
    const c = await admin<{ id: string; code: string }>(`select id, code from countries`);
    gz = c.find((x) => x.code === 'GZ')!.id;
    eg = c.find((x) => x.code === 'EG')!.id;
    user = (await admin<{ id: string }>(`insert into users (email, name_en, cognito_sub) values ('imp@example.org', 'Importer', 'imp-sub') returning id`))[0]!.id;
  });
  afterAll(async () => {
    await tdb.stop();
  });

  it('creates households with ref codes in the batch country, copies sealed IDs, and does nothing the second time', async () => {
    const id = await batch(gz, [
      { key: 'H', raw: person(true, 'Head One'), sealed: true },
      { key: 'H', raw: person(false, 'Kid One') },
      { key: 'G', raw: person(true, 'Head Two', { status: 'applicant', householdKey: 'G' }) },
    ]);
    expect(await commitImport({ db, chunk: 1 }, id)).toBe(2);
    expect(await commitImport({ db }, id)).toBe(0);
    const hh = await admin<{ status: string; ref_code: string | null; country_id: string; created_by: string }>(
      `select h.status, h.ref_code, h.country_id, h.created_by from households h join import_rows r on r.household_id = h.id where r.batch_id = $1 group by 1,2,3,4 order by 1`, [id]);
    expect(hh).toEqual([
      { status: 'active_imported', ref_code: expect.stringMatching(/^TP-GZ-\d{5}$/), country_id: gz, created_by: user },
      { status: 'pending_review', ref_code: null, country_id: gz, created_by: user },
    ]);
    const p = await admin<{ id_last4: string; id_number_enc: Buffer; id_hmac: Buffer; role_in_household: string }>(
      `select p.id_last4, p.id_number_enc, p.id_hmac, p.role_in_household from persons p join import_rows r on r.person_id = p.id where r.batch_id = $1 and r.row_number = 2`, [id]);
    expect(p[0]!.id_last4).toBe('4567');
    expect(p[0]!.id_number_enc.toString()).toBe('sealed-bytes');
    expect(p[0]!.id_hmac.toString()).toBe('hmac-bytes');
    expect((await admin<{ status: string }>(`select status from import_batches where id = $1`, [id]))[0]!.status).toBe('committed');
    // 3 persons, each with an import assessment, needs_review determination and one open zakat_review item
    expect((await admin<{ n: string }>(`select count(*) n from zakat_assessments where change_reason_kind = 'import' and outcome = 'needs_review'`))[0]!.n).toBe('3');
    expect((await admin<{ n: string }>(`select count(*) n from review_items where kind = 'zakat_review' and status = 'open'`))[0]!.n).toBe('3');
  });

  it('refreshes the families statistics after the commit, so the planner sees the imported rows (app.analyze_families, worker only)', async () => {
    const stats = async () => (await admin<{ relname: string; reltuples: number; n: number }>(
      `select c.relname, c.reltuples::int as reltuples,
              (case c.relname when 'households' then (select count(*) from households) else (select count(*) from persons) end)::int as n
         from pg_class c where c.relname in ('households', 'persons') and c.relkind = 'r' order by 1`));
    // rows the statistics do not know about yet; autovacuum is off on the two tables meanwhile, so it cannot analyze them first
    await admin(`alter table households set (autovacuum_enabled = false); alter table persons set (autovacuum_enabled = false)`);
    try {
      await admin(`with hs as (insert into households (country_id, status, intake_source, preferred_language)
                     select $1, 'active', 'staff', 'ar' from generate_series(1, 40) returning id)
                   insert into persons (country_id, household_id, role_in_household, name_en) select $1, id, 'head', 'Unanalyzed' from hs`, [gz]);
      const id = await batch(gz, Array.from({ length: 30 }, (_, i) => ({ key: `S${i}`, raw: person(true, `Stats Head ${i}`, { householdKey: `S${i}` }) })));
      expect((await stats()).every((s) => s.reltuples !== s.n), 'stale before the commit').toBe(true);
      await commitImport({ db }, id);
      for (const s of await stats()) expect(s.reltuples, s.relname).toBe(s.n);
    } finally {
      await admin(`alter table households reset (autovacuum_enabled); alter table persons reset (autovacuum_enabled)`);
    }
    await expect(sql`select app.analyze_families()`.execute(tdb.asRole('app_api', [gz], user))).rejects.toThrow(/permission denied/);
    const def = await admin<{ prosecdef: boolean; proconfig: string[]; owner: string }>(
      `select p.prosecdef, p.proconfig, pg_get_userbyid(p.proowner) as owner from pg_proc p where p.oid = 'app.analyze_families()'::regprocedure`);
    expect(def).toEqual([{ prosecdef: true, proconfig: ['search_path=pg_catalog', 'lock_timeout=2s'], owner: 'app_owner' }]);
  });

  it('analyzes only after a run that committed households, and a failed analyze is logged, never failing the committed job', async () => {
    const id = await batch(gz, [{ key: 'L', raw: person(true, 'Lock Head', { householdKey: 'L' }) }]);
    // another session holds a lock ANALYZE must wait for: the function gives up after lock_timeout (2 s)
    const holder = new pg.Client({ connectionString: tdb.url });
    await holder.connect();
    const lines: string[] = [];
    try {
      await holder.query('begin');
      await holder.query('lock table persons in share update exclusive mode');
      expect(await commitImport({ db, log: (l) => lines.push(l) }, id)).toBe(1);
      expect(lines).toHaveLength(1);
      expect(JSON.parse(lines[0]!)).toMatchObject({ alert: 'import_analyze_failed', batchId: id, detail: expect.stringMatching(/lock timeout/) });
      expect((await admin(`select 1 from persons where name_en = 'Lock Head'`)).length).toBe(1); // the data stays committed
      // a run with nothing left commits nothing and does not analyze (it would wait for the lock and log again)
      const started = Date.now();
      expect(await commitImport({ db, log: (l) => lines.push(l) }, id)).toBe(0);
      expect(lines).toHaveLength(1);
      expect(Date.now() - started).toBeLessThan(1500);
    } finally {
      await holder.query('rollback').catch(() => undefined);
      await holder.end();
    }
  });

  it('pins the session scope for the batch only: the worker connection is back to no country, and cannot read or call anything else', async () => {
    const id = await batch(eg, [{ key: 'H', raw: person(true, 'Egyptian Head') }]);
    await commitImport({ db }, id);
    const [row] = (await sql<{ c: string | null; u: string | null }>`select current_setting('app.country_ids', true) as c, current_setting('app.user_id', true) as u`.execute(db)).rows;
    expect(row).toEqual({ c: '', u: '' });
    expect((await admin<{ code: string }>(`select c.code from households h join countries c on c.id = h.country_id join import_rows r on r.household_id = h.id where r.batch_id = $1`, [id]))[0]!.code).toBe('EG');
    await expect(sql`select * from import_rows`.execute(db)).rejects.toThrow(/permission denied/);
    await expect(sql`select * from import_batches`.execute(db)).rejects.toThrow(/permission denied/);
    await expect(sql`select app.next_ref_code(${gz}::uuid)`.execute(db)).rejects.toThrow(/permission denied/);
    const api = tdb.asRole('app_api', [gz], user);
    await expect(sql`select app.import_commit_chunk(${id}::uuid)`.execute(api)).rejects.toThrow(/permission denied/);
  });

  it('refuses a batch whose commit was never requested, or that is not validated', async () => {
    const id = await batch(gz, [{ key: 'H', raw: person(true, 'Never Asked') }], { requested: false });
    await expect(commitImport({ db }, id)).rejects.toThrow(/not ready to commit/);
    await expect(commitImport({ db }, '00000000-0000-0000-0000-000000000000')).rejects.toThrow(/not found/);
    expect((await admin(`select 1 from persons where name_en = 'Never Asked'`)).length).toBe(0);
  });

  it('leaves a household out whole when one of its rows is an error, or a duplicate unless includeDuplicates', async () => {
    const dup = await batch(gz, [
      { key: 'D', raw: person(true, 'Dup Head', { householdKey: 'D' }), status: 'duplicate' },
      { key: 'D', raw: person(false, 'Dup Kid', { householdKey: 'D' }) },
      { key: 'E', raw: person(true, 'Err Head', { householdKey: 'E' }) },
      { key: 'E', raw: person(false, 'Err Kid', { householdKey: 'E' }), status: 'error' },
    ]);
    await commitImport({ db }, dup);
    const st = await admin<{ row_number: number; status: string; messages: string[] }>(`select row_number, status, messages from import_rows where batch_id = $1 order by 1`, [dup]);
    expect(st.map((r) => r.status)).toEqual(['skipped', 'skipped', 'skipped', 'error']);
    expect(st[0]!.messages).toEqual(['skipped:duplicate']);
    expect(st[2]!.messages).toEqual(['skipped:household_has_errors']);
    const incl = await batch(gz, [{ key: 'D', raw: person(true, 'Dup Head Two', { householdKey: 'D' }), status: 'duplicate' }], { mapping: { columns: {}, includeDuplicates: true } });
    await commitImport({ db }, incl);
    expect((await admin<{ status: string }>(`select status from import_rows where batch_id = $1`, [incl]))[0]!.status).toBe('imported');
  });

  it('skips a household whose ID number already belongs to a person in the country (duplicate_at_commit), unless includeDuplicates', async () => {
    const [hh] = await admin<{ id: string }>(`insert into households (country_id, status, intake_source, preferred_language) values ($1,'active','staff','ar') returning id`, [gz]);
    await admin(`insert into persons (country_id, household_id, role_in_household, name_en, id_hmac) values ($1,$2,'head','Existing', 'hmac-same')`.replace("'hmac-same'", "'\\x686d61632d73616d65'"), [gz, hh!.id]);
    const rows = [
      { key: 'Q', raw: person(true, 'Q Head', { householdKey: 'Q' }), sealed: true },
      { key: 'Q', raw: person(false, 'Q Kid', { householdKey: 'Q' }) },
    ];
    const b1 = await batch(gz, rows);
    await admin(`update import_rows set id_hmac = '\\x686d61632d73616d65' where batch_id = $1 and row_number = 2`, [b1]);
    await commitImport({ db }, b1);
    const st = await admin<{ status: string; messages: string[] }>(`select status, messages from import_rows where batch_id = $1 order by row_number`, [b1]);
    expect(st).toEqual([{ status: 'skipped', messages: ['duplicate_at_commit'] }, { status: 'skipped', messages: ['duplicate_at_commit'] }]);
    expect((await admin(`select 1 from persons where name_en = 'Q Head'`)).length).toBe(0);
    const b2 = await batch(gz, [rows[0]!], { mapping: { columns: {}, includeDuplicates: true } });
    await admin(`update import_rows set id_hmac = '\\x686d61632d73616d65' where batch_id = $1`, [b2]);
    await commitImport({ db }, b2);
    expect((await admin(`select 1 from persons where name_en = 'Q Head'`)).length).toBe(1);
  });

  it('keeps ref codes sequential per country and rolls a failed chunk back whole', async () => {
    // an unknown program code at commit time skips the household before anything is created
    const id = await batch(gz, [{ key: 'P', raw: person(true, 'Program Head', { householdKey: 'P', programCodes: ['GONE'] }) }]);
    await commitImport({ db }, id);
    expect((await admin<{ status: string; messages: string[] }>(`select status, messages from import_rows where batch_id = $1`, [id]))[0]).toEqual({ status: 'skipped', messages: ['skipped:program_unknown'] });
    // a row that breaks the insert (a person id that already exists) aborts the whole chunk: no household, no ref code consumed
    const [lone] = await admin<{ id: string }>(`insert into households (country_id, status, intake_source, preferred_language) values ($1,'active','staff','ar') returning id`, [gz]);
    const [dupe] = await admin<{ id: string }>(`insert into persons (country_id, household_id, role_in_household, name_en) values ($1,$2,'head','Already Here') returning id`, [gz, lone!.id]);
    const bad = await batch(gz, [{ key: 'X', raw: person(true, 'Collide', { householdKey: 'X' }) }]);
    await admin(`update import_rows set person_id = $1 where batch_id = $2`, [dupe!.id, bad]);
    const before = (await admin<{ next: number }>(`select next from ref_code_counters where country_id = $1`, [gz]))[0]!.next;
    await expect(commitImport({ db }, bad)).rejects.toThrow();
    expect((await admin<{ next: number }>(`select next from ref_code_counters where country_id = $1`, [gz]))[0]!.next).toBe(before);
    expect((await admin(`select 1 from import_rows where batch_id = $1 and status = 'ok'`, [bad])).length).toBe(1);
    // and the failed batch can be marked failed, once
    await markImportFailed({ db }, bad);
    expect((await admin<{ status: string }>(`select status from import_batches where id = $1`, [bad]))[0]!.status).toBe('failed');
  });
});
