import 'reflect-metadata';
import { createHash } from 'node:crypto';
import { sql } from 'kysely';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { normalizePhone } from '@bms/shared';
import { startTestDb, type TestDb } from '@bms/test-db';
import { buildListQuery, type ListQueryArgs } from './households.service';

/**
 * The list and search plans must not depend on table statistics (fix/list-search-plan-robust; staging, 2026-12-12).
 *
 * The state reproduced here is the one a fresh production database is in: 0027 analyzes households and persons while
 * they are EMPTY (pg_class says 0 rows), the trigram index was built empty (its GIN metapage says no entries until a
 * VACUUM), and then an import fills the tables before any autovacuum or app.analyze_families() runs. The planner then
 * takes every `country_id = X` to match about one row. On staging that turned a phone search into a semi-join that re-ran
 * the whole match union once per household (8.5 s), and every page row's head lookup into a scan of the country's persons.
 *
 * Why plan-shape assertions and not only timings: at this size the bad plans cost 40-500 ms here, not seconds, and a CI
 * machine's timings vary by more than that; the shapes are what changed and they do not vary. Each assertion names a
 * specific failure seen on staging (the match set evaluated more than once; persons_id_hmac or another country-only scan
 * serving a head or dependents lookup; the name search off persons_name_search). One generous time bound per query
 * catches anything else gone badly wrong.
 */

type PlanNode = {
  'Node Type': string;
  'Relation Name'?: string;
  'Index Name'?: string;
  'Function Name'?: string;
  'Index Cond'?: string;
  'Actual Loops': number;
  'Rows Removed by Filter'?: number;
  Plans?: PlanNode[];
};
type Explained = { Plan: PlanNode; 'Execution Time': number };

const nodesOf = (p: PlanNode): PlanNode[] => [p, ...(p.Plans ?? []).flatMap(nodesOf)];

describe('households list and search plans without statistics', () => {
  let db: TestDb;
  let api: ReturnType<TestDb['asRole']>;
  let gz: string;
  let phoneCode: string;
  let phone: string;

  beforeAll(async () => {
    db = await startTestDb();
    await db.migrate();
    const c = new pg.Client({ connectionString: db.url });
    await c.connect();
    try {
      const families = ['households', 'persons', 'person_contacts', 'phone_numbers', 'enrollments', 'zakat_eligibility_determinations'];
      // analyzed while empty (0027 already did households and persons), and no autovacuum/autoanalyze while we fill them
      for (const t of families) {
        await c.query(`analyze ${t}`);
        await c.query(`alter table ${t} set (autovacuum_enabled = false)`);
      }
      const g = (await c.query<{ id: string; phone_code: string }>(`select id, phone_code from countries where code = 'GZ'`)).rows[0]!;
      [gz, phoneCode] = [g.id, g.phone_code];
      // 1,200 households, 5,000 persons (a head each, 3,800 others), a phone for 90% of the heads; Arabic and English names
      // drawn from short lists, so common words match hundreds of people as real names do.
      await c.query(`
        create temp table names as
        select array['محمد','أحمد','محمود','خالد','يوسف','إبراهيم','عمر','علي','حسن','سعيد','مصطفى','سامي','ناصر','وليد','طارق','فاطمة','مريم','زينب','سارة','ليلى'] as ar,
               array['Mohammed','Ahmad','Mahmoud','Khaled','Yousef','Ibrahim','Omar','Ali','Hasan','Saeed','Mustafa','Sami','Nasser','Walid','Tareq','Fatima','Maryam','Zainab','Sara','Layla'] as en,
               array['النجار','الحسن','أبو شمالة','الشوا','الأغا','حمدان','شعث','الريس','الكرد','السقا','عاشور','بركة','الفرا','القدوة','جبر','الغول','مهنا','البطش','عودة','صيام'] as far,
               array['Al-Najjar','Al-Hasan','Abu Shamala','Al-Shawa','Al-Agha','Hamdan','Shaath','Al-Rayes','Al-Kurd','Al-Saqqa','Ashour','Baraka','Al-Farra','Al-Qudwa','Jaber','Al-Ghoul','Muhanna','Al-Batsh','Odeh','Siam'] as fen`);
      await c.query(`
        insert into households (id, country_id, ref_code, status, family_type, intake_source, preferred_language)
        select ('00000000-0000-4000-8000-' || lpad(g::text, 12, '0'))::uuid, $1, 'TP-GZ-' || lpad(g::text, 5, '0'),
               (array['active','active','active','pending_review','waiting_list','inactive'])[1 + g % 6], 'two_parents', 'staff', 'ar'
        from generate_series(1, 1200) g`, [gz]);
      await c.query(`
        insert into persons (country_id, household_id, role_in_household, name_ar, name_en, dob, gender, deceased)
        select $1, ('00000000-0000-4000-8000-' || lpad((1 + k % 1200)::text, 12, '0'))::uuid,
               case when k < 1200 then 'head' when k % 5 = 0 then 'spouse' when k % 7 = 0 then 'other_child' else 'child' end,
               n.ar[1 + (k * 7) % 20] || ' ' || n.ar[1 + (k * 13) % 15] || ' ' || n.far[1 + (k % 1200) % 20],
               n.en[1 + (k * 7) % 20] || ' ' || n.en[1 + (k * 13) % 15] || ' ' || n.fen[1 + (k % 1200) % 20],
               '1990-01-01', 'male', k % 50 = 49
        from generate_series(0, 4999) k, names n`, [gz]);
      await c.query(`insert into phone_numbers (e164) select '+97059' || lpad(g::text, 7, '0') from generate_series(1, 1200) g where g % 10 <> 0`);
      await c.query(`
        insert into person_contacts (country_id, person_id, phone_number_id, contact_role)
        select $1, p.id, n.id, 'own'
        from persons p join phone_numbers n on n.e164 = '+97059' || lpad(right(p.household_id::text, 12)::int::text, 7, '0')
        where p.role_in_household = 'head'`, [gz]);
      phone = '+970590000417';
      // the reproduced state: rows are there, the statistics still say the tables are empty
      const stats = (await c.query<{ relname: string; reltuples: number }>(
        `select relname, reltuples from pg_class where relname in ('households', 'persons') order by relname`)).rows;
      expect(stats).toEqual([{ relname: 'households', reltuples: 0 }, { relname: 'persons', reltuples: 0 }]);
      expect((await c.query(`select count(*)::int as n from persons`)).rows[0].n).toBe(5000);
      expect((await c.query(`select count(*)::int as n from person_contacts`)).rows[0].n).toBe(1080);
    } finally {
      await c.end();
    }
    api = db.asRole('app_api', [gz]);
  });
  afterAll(async () => {
    await db?.stop();
  });

  const args = (filter: ListQueryArgs['filter'], after: ListQueryArgs['after'] = null): ListQueryArgs => ({
    countryIds: [gz],
    filter,
    phones: [filter.q ? normalizePhone(filter.q, phoneCode) : null].filter((p) => p !== null),
    idHmac: filter.q ? createHash('sha256').update(filter.q).digest() : null,
    after,
    limit: 50,
  });
  async function explain(a: ListQueryArgs): Promise<{ nodes: PlanNode[]; ms: number; nameSearchScans: number }> {
    return api.transaction().execute(async (trx) => {
      const scans = async () => (await sql<{ n: number }>`select pg_stat_get_xact_numscans('persons_name_search'::regclass)::int as n`.execute(trx)).rows[0]!.n;
      const before = await scans();
      const r = await sql<{ 'QUERY PLAN': Explained[] }>`explain (analyze, format json) ${buildListQuery(a)}`.execute(trx);
      const e = r.rows[0]!['QUERY PLAN'][0]!;
      return { nodes: nodesOf(e.Plan), ms: e['Execution Time'], nameSearchScans: (await scans()) - before };
    });
  }
  /**
   * Persons are only read by household (head, dependents: persons_head / persons_household) or, in a search's match
   * branches, by person id (the phone branch) or by id_hmac (the ID branch); never by country alone, as the staging plans
   * did through persons_id_hmac, filtering out every other person of the country on each page row.
   */
  function expectPersonsByHousehold(nodes: PlanNode[]) {
    for (const n of nodes.filter((x) => x['Relation Name'] === 'persons')) {
      // a bitmap heap scan reads through the bitmap index scan(s) below it
      const under = n['Node Type'] === 'Bitmap Heap Scan' ? nodesOf(n).find((x) => x['Node Type'] === 'Bitmap Index Scan') : n;
      const ix = under?.['Index Name'] ?? n['Node Type'];
      const cond = under?.['Index Cond'] ?? '';
      const ok = ix === 'persons_head' || ix === 'persons_household' || ix === 'persons_pkey' || ix === 'persons_id_country_id_key'
        || (ix === 'persons_id_hmac' && /id_hmac = /.test(cond));
      expect(ok, `persons read through ${ix} (${cond})`).toBe(true);
      expect(n['Rows Removed by Filter'] ?? 0, `${ix} filters persons it should not read`).toBeLessThan(10);
    }
  }
  /** Nothing runs more than once per row of the page (51): no per-household re-run of a match branch or of a lookup. */
  function expectPerPageRowAtMost(nodes: PlanNode[]) {
    const worst = nodes.reduce((m, n) => (n['Actual Loops'] > m['Actual Loops'] ? n : m), nodes[0]!);
    expect(worst['Actual Loops'], `${worst['Node Type']} ${worst['Index Name'] ?? worst['Function Name'] ?? ''} loops`).toBeLessThanOrEqual(51);
  }

  // Not asserted: which households index serves the page. With these statistics the planner may read the country's
  // households off households_status and sort them (about 1 ms here, linear in the country) instead of reading the page off
  // households_list; nothing in the query rules that out (see buildListQuery).
  it('a plain list page looks up heads and dependents by household, once per page row', async () => {
    const r = await explain(args({}));
    expectPersonsByHousehold(r.nodes);
    expectPerPageRowAtMost(r.nodes);
    expect(r.ms).toBeLessThan(200);
  });

  it('a later page and a status page do the same', async () => {
    const first = (await buildListQuery(args({})).execute(api)).rows as Array<{ id: string; sort_name: string | null }>;
    expect(first).toHaveLength(51);
    for (const a of [args({}, { values: [first[49]!.sort_name], id: first[49]!.id }), args({ status: 'active' })]) {
      const r = await explain(a);
      expectPersonsByHousehold(r.nodes);
      expectPerPageRowAtMost(r.nodes);
      expect(r.ms).toBeLessThan(200);
    }
  });

  it("one case worker's families, and nobody's, are listed as cheaply as a status page, also on a later page", async () => {
    const c = new pg.Client({ connectionString: db.url });
    await c.connect();
    let worker: string;
    try {
      worker = (await c.query<{ id: string }>(`insert into users (email, name_en) values ('plan-worker@example.org', 'Worker') returning id`)).rows[0]!.id;
      await c.query(`update households set case_worker_id = $1 where right(id::text, 1) in ('1', '2', '3')`, [worker]);
    } finally {
      await c.end();
    }
    for (const w of [worker, 'nobody']) {
      const first = (await buildListQuery(args({ worker: w })).execute(api)).rows as Array<{ id: string; sort_name: string | null; cw_id: string | null }>;
      expect(first).toHaveLength(51);
      expect(new Set(first.map((x) => x.cw_id))).toEqual(new Set([w === 'nobody' ? null : worker]));
      for (const a of [args({ worker: w }), args({ worker: w }, { values: [first[49]!.sort_name], id: first[49]!.id })]) {
        const r = await explain(a);
        expectPersonsByHousehold(r.nodes);
        expectPerPageRowAtMost(r.nodes);
        expect(r.ms).toBeLessThan(200);
      }
    }
  });

  it('the zakat filter (no household matches, so every household is checked) looks up each head by household', async () => {
    const r = await explain(args({ zakat: 'eligible' }));
    expectPersonsByHousehold(r.nodes);
    expect(r.ms).toBeLessThan(500);
  });

  it('a phone search evaluates its match branches once, not once per household', async () => {
    const q = '0' + phone.slice(4);
    const rows = (await buildListQuery(args({ q })).execute(api)).rows as Array<{ id: string }>;
    expect(rows.map((x) => x.id)).toEqual(['00000000-0000-4000-8000-000000000417']);
    const r = await explain(args({ q }));
    // staging: a Nested Loop Semi Join ran the four-branch union once per household (1,200 loops)
    const fn = r.nodes.filter((n) => n['Function Name'] === 'household_ids_by_name');
    expect(fn).toHaveLength(1);
    expect(fn[0]!['Actual Loops']).toBe(1);
    expect(r.nodes.some((n) => n['Relation Name'] === 'phone_numbers'), 'the phone branch is in the plan').toBe(true);
    expectPerPageRowAtMost(r.nodes);
    expectPersonsByHousehold(r.nodes);
    expect(r.ms).toBeLessThan(500);
  });

  it('a name search goes through persons_name_search, evaluates the match set once (also for a later page), and looks heads up by household', async () => {
    for (const q of ['النجار', 'Mohammed Al-Najjar']) {
      const r = await explain(args({ q }));
      expect(r.nameSearchScans, `${q}: persons_name_search is used`).toBeGreaterThan(0);
      const fn = r.nodes.filter((n) => n['Function Name'] === 'household_ids_by_name');
      expect(fn.length).toBeGreaterThan(0);
      for (const f of fn) expect(f['Actual Loops']).toBeLessThanOrEqual(1);
      expectPerPageRowAtMost(r.nodes);
      expectPersonsByHousehold(r.nodes);
      expect(r.ms).toBeLessThan(500);
    }
    const first = (await buildListQuery(args({ q: 'النجار' })).execute(api)).rows as Array<{ id: string; sort_name: string | null }>;
    expect(first).toHaveLength(51);
    const later = await explain(args({ q: 'النجار' }, { values: [first[49]!.sort_name], id: first[49]!.id }));
    // the named and the unnamed scan of a later page share one evaluation of the match set
    expect(later.nodes.filter((n) => n['Function Name'] === 'household_ids_by_name')).toHaveLength(1);
  });
});
