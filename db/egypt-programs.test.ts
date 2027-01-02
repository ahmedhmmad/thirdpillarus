import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { sql } from 'kysely';
import { MEDICAL_RULE_FIELDS } from '@bms/shared';
import { startTestDb, type TestDb } from '@bms/test-db';
import { migrate } from './migrate';
import { migrateOnly } from './staged-migrate';

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

/** The Egypt programs specification (2026-12-30): what 0122 and 0123 put in the database. */
describe('Egypt programs (0122, 0123)', () => {
  let db: TestDb;
  let eg: string, loc: string;
  const a = async (text: string, params: unknown[] = []): Promise<Row[]> => {
    const c = new pg.Client({ connectionString: db.url });
    await c.connect();
    try { return (await c.query(text, params)).rows; } finally { await c.end(); }
  };
  const one = async (text: string, params: unknown[] = []) => (await a(text, params))[0]!;
  const program = async (code: string) => (await one(`select id from programs where code = $1`, [code])).id as string;

  beforeAll(async () => {
    db = await startTestDb();
    await db.migrate({ seededPrograms: true });
    eg = (await one(`select id from countries where code = 'EG'`)).id;
    loc = (await one(`insert into locations (country_id, name, address, map_url) values ($1,'Hall','S1','https://maps.google.com/?q=1') returning id`, [eg])).id;
  });
  afterAll(() => db?.stop());

  let n = 0;
  const family = async (o: { program?: string; housing?: object } = {}) => {
    n += 1;
    const hh = (await one(`insert into households (country_id, status, intake_source, preferred_language, housing) values ($1,'active','staff','ar',$2) returning id`, [eg, JSON.stringify(o.housing ?? {})])).id as string;
    const head = (await one(`insert into persons (country_id, household_id, role_in_household, name_en) values ($1,$2,'head',$3) returning id`, [eg, hh, `P${n}`])).id as string;
    if (o.program) await a(`insert into enrollments (country_id, household_id, program_id, status) values ($1,$2,$3,'active')`, [eg, hh, o.program]);
    return { hh, head };
  };
  const distribution = async (programId: string, status = 'pending', title = 'T') => {
    n += 1;
    const id = (await one(`insert into distributions (country_id, ref_code, program_id, title, status, date, location_id, fund_rule, funding_source, unit, currency)
      values ($1,$2,$3,$4,'pending','2031-01-05',$5,'zakat_and_sadaqah','pool','household','EGP') returning id`, [eg, `DST-EG-T${n}`, programId, title, loc])).id as string;
    await a(`insert into distribution_items (distribution_id, kind, amount_minor) values ($1,'cash',500000)`, [id]);
    if (status !== 'pending') await a(`update distributions set status = $2 where id = $1`, [id, status]);
    return id;
  };

  it('has the 19 programs, active, in Egypt only, in the order of the specification', async () => {
    const rows = await a(`select p.code, p.status, p.active, p.category, p.aid_unit, p.aid_kind, p.one_off, pc.frequency, pc.amount_minor::int as amount, pc.amount_options::text as options, pc.currency, pc.slots, pc.start_month, pc.end_month, pc.pay_local
      from programs p join program_countries pc on pc.program_id = p.id join countries c on c.id = pc.country_id and c.code = 'EG' order by p.created_at`);
    expect(rows.map((r) => r.code)).toEqual(['gca', 'gca_w', 'gca_c', 'gca_e', 'gca_m', 'gca_a', 'med', 'hs_rent', 'hs_furn', 'orph', 'stud', 'fam', 'cl_o', 'cl_g', 'ev_og', 'ev_om', 'ow', 'meals', 'quran']);
    expect((await a(`select count(*)::int as n from program_countries`))[0]!.n).toBe(19);
    expect(rows.every((r) => r.status === 'active' && r.active && r.pay_local)).toBe(true);
    const by = Object.fromEntries(rows.map((r) => [r.code, r]));
    for (const c of ['gca', 'gca_w', 'gca_c', 'gca_e', 'gca_m', 'gca_a']) expect(by[c]).toMatchObject({ category: 'cash', frequency: 'one_time', amount: null, options: '{10000,12500,15000,20000}', currency: 'USD', slots: null, aid_kind: 'cash', one_off: true });
    expect(by.med).toMatchObject({ category: 'medical', amount: null, currency: null, aid_kind: 'cash' });
    expect(by.hs_rent).toMatchObject({ category: 'housing', frequency: 'monthly', amount: 25000, start_month: 1, end_month: 12, aid_kind: 'cash', one_off: false });
    expect(by.hs_furn).toMatchObject({ frequency: 'one_time', amount: 100000, aid_kind: 'other_aid' });
    expect(by.orph).toMatchObject({ category: 'sponsorship', frequency: 'monthly_or_quarterly', amount: 5000, slots: 260, aid_unit: 'person', start_month: 1, end_month: 12 });
    expect(by.stud).toMatchObject({ frequency: 'monthly', amount: 3000, slots: 300, aid_unit: 'person' });
    expect(by.fam).toMatchObject({ frequency: 'monthly', amount: 15000, aid_unit: 'household' });
    for (const c of ['cl_o', 'cl_g']) expect(by[c]).toMatchObject({ category: 'events', amount: 5000, aid_kind: 'clothing_voucher' });
    for (const c of ['ev_og', 'ev_om', 'ow', 'meals']) expect(by[c]).toMatchObject({ category: 'events', amount: null, aid_kind: 'other_aid' });
    expect(by.quran).toMatchObject({ category: 'events', amount: null, aid_kind: 'cash' });
    expect(await a(`select 1 from pg_policies where policyname like 'tmp_%'`)).toEqual([]);
    expect(await a(`select 1 from pg_proc where proname like 'tmp_%'`)).toEqual([]);
  });

  it('has rules on exactly the programs that have one, and "not enrolled" names the program itself', async () => {
    const rules = Object.fromEntries((await a(`select p.code, r.rules from program_rules r join programs p on p.id = r.program_id`)).map((r) => [r.code, r.rules]));
    const tag = (value: string) => [{ field: 'tags', op: 'includes', value }];
    const free = async (code: string) => ({ field: 'enrolments', op: 'does_not_include', value: await program(code) });
    expect(rules).toEqual({
      gca_w: tag('widow'), gca_c: tag('cancer_patient'), gca_e: tag('new_medical_evacuee'), gca_m: tag('medical_case'), gca_a: tag('amputee'), ow: tag('orphan'),
      med: [{ field: 'anyCondition', op: 'is', value: true }, { field: 'highestUrgency', op: 'is_one_of', value: ['urgent', 'critical'] }],
      hs_rent: [{ field: 'needsRent', op: 'is', value: true }, await free('hs_rent')],
      orph: [...tag('orphan'), await free('orph')],
    });
    // every tag a rule names exists
    const keys = (await a(`select key from tags`)).map((t) => t.key);
    for (const r of Object.values(rules).flat() as Row[]) if (r.field === 'tags') expect(keys).toContain(r.value);
  });

  it('a database that already has 0124 to 0130 (staging) takes 0122, 0123, 0131 and 0132 later and ends the same as a new one', async () => {
    const late = await startTestDb();
    const read = async (url: string) => {
      const c = new pg.Client({ connectionString: url });
      await c.connect();
      try {
        const q = async (text: string) => (await c.query<{ x: string }>(text)).rows.map((r) => r.x);
        return {
          functions: await q(`select pg_get_functiondef(p.oid) || coalesce(array_to_string(array(select unnest(p.proacl)::text order by 1), ','), '') as x from pg_proc p where p.pronamespace = 'app'::regnamespace and p.prokind = 'f' order by p.oid::regprocedure::text`),
          policies: await q(`select concat_ws('|', tablename, policyname, permissive, roles::text, cmd, qual, with_check) as x from pg_policies order by 1`),
          triggers: await q(`select pg_get_triggerdef(oid) as x from pg_trigger where not tgisinternal order by 1`),
          programs: await q(`select code as x from programs order by created_at, code`),
        };
      } finally { await c.end(); }
    };
    try {
      await migrateOnly(late.url, (n) => !/^(0122|0123|0131|0132)_/.test(n));
      await migrate(late.url);
      const [x, y] = [await read(late.url), await read(db.url)];
      expect(x.functions).toEqual(y.functions);
      expect(x.policies).toEqual(y.policies);
      expect(x.triggers).toEqual(y.triggers);
      expect(x.programs).toEqual(y.programs);
    } finally { await late.stop(); }
  });

  it('status and active stay in step', async () => {
    const id = (await one(`insert into programs (code, name_ar, name_en, active) values ('st','st','st',false) returning id`)).id;
    const get = () => one(`select status, active from programs where id = $1`, [id]);
    expect(await get()).toEqual({ status: 'draft', active: false });
    await a(`update programs set status = 'active' where id = $1`, [id]);
    expect(await get()).toEqual({ status: 'active', active: true });
    await a(`update programs set active = false where id = $1`, [id]);
    expect(await get()).toEqual({ status: 'archived', active: false });
    await a(`update programs set active = true where id = $1`, [id]);
    expect(await get()).toEqual({ status: 'active', active: true });
    await a(`delete from programs where id = $1`, [id]);
  });

  describe('schedules', () => {
    const go = async (s: string, date: string) => (await sql<{ r: string }>`select app.schedule_run(${s}::uuid, ${date}::date, 'Title') as r`.execute(db.asRole('app_worker'))).rows[0]!.r;
    const schedule = async (code: string, quarterly = false) => (await one(`insert into distribution_schedules (program_id, country_id, location_id, fund_rule, day, quarterly) values ($1,$2,$3,'zakat_and_sadaqah',5,$4) returning id`, [await program(code), eg, loc, quarterly])).id as string;
    const made = (code: string) => a(`select d.currency, i.amount_minor::int as amount from distributions d join distribution_items i on i.distribution_id = d.id join programs p on p.id = d.program_id where p.code = $1 order by d.date`, [code]);

    it('without a confirmed rate it creates nothing and says why, then creates it once the rate is there', async () => {
      const s = await schedule('hs_rent');
      expect(await go(s, '2031-01-05')).toBe('blocked');
      expect(await a(`select blocked from distribution_schedule_runs where schedule_id = $1`, [s])).toEqual([{ blocked: 'no_rate' }]);
      await a(`insert into rates (rate_date, currency, usd_per_unit, source, status) values ('2030-12-01','EGP',0.021,'manual','proposed')`);
      expect(await go(s, '2031-01-05')).toBe('blocked'); // proposed is not confirmed
      await a(`insert into rates (rate_date, currency, usd_per_unit, source, status) values ('2030-11-01','EGP',0.02,'manual','confirmed')`);
      expect(await go(s, '2031-01-05')).toBe('created');
      // $250 at 0.02 USD a pound
      expect(await made('hs_rent')).toEqual([{ currency: 'EGP', amount: 1250000 }]);
    });

    it('monthly or quarterly: $50 every month, or $150 every 3 months', async () => {
      const s = await schedule('orph', true);
      const freq = async () => (await a(`select frequency from app.schedules_active() where id = $1`, [s]))[0]!.frequency;
      expect(await freq()).toBe('quarterly');
      expect(await go(s, '2031-01-05')).toBe('created');
      await a(`update distribution_schedules set quarterly = false where id = $1`, [s]);
      expect(await freq()).toBe('monthly');
      expect(await go(s, '2031-02-05')).toBe('created');
      expect((await made('orph')).map((r) => r.amount)).toEqual([750000, 250000]);
    });
  });

  it('rounds the local amount to a whole pound and never below one', async () => {
    const local = async (usd: number, rate: string) => Number((await one(`select app.local_amount($1, 'EGP', $2::numeric) as v`, [usd, rate])).v);
    expect(await local(10000, '0.0209')).toBe(478500); // 4784.69
    expect(await local(1, '0.02')).toBe(100);
  });

  it('one family can get its own amount while the distribution is pending, and only of cash', async () => {
    const p = await program('gca');
    const d = await distribution(p);
    const f = await family();
    const r = (await one(`insert into distribution_recipients (country_id, distribution_id, household_id, amount_minor) values ($1,$2,$3,750000) returning id`, [eg, d, f.hh])).id;
    await a(`update distribution_recipients set amount_minor = 600000 where id = $1`, [r]);
    await a(`update distributions set status = 'scheduled' where id = $1`, [d]);
    await expect(a(`update distribution_recipients set amount_minor = 1 where id = $1`, [r])).rejects.toThrow(/only while the distribution is pending/);
    // a family added on the day can still be given its amount
    await a(`insert into distribution_recipients (country_id, distribution_id, household_id, amount_minor) values ($1,$2,$3,750000)`, [eg, d, (await family()).hh]);
  });

  it('a partner pays up to an amount or up to a number of families, never both', async () => {
    const partner = (await one(`insert into partners (name, type) values ('Partner','charity') returning id`)).id;
    const d = await distribution(await program('gca'));
    const row = (budget: number | null, families: number | null) => a(`insert into distribution_funding (distribution_id, partner_id, budget_minor, families_limit, fund, position) values ($1,$2,$3,$4,'sadaqah',1)`, [d, partner, budget, families]);
    await expect(row(100, 5)).rejects.toThrow(/distribution_funding_share/);
    await row(null, 5);
  });

  it('a title with both names of the program has neither in front of a family', async () => {
    const shown = async (title: string) => (await one(`select app.family_facing_title($1, $2) as x`, [title, await program('gca_c')])).x;
    expect(await shown('General Cash Assistance – Cancer Patients / مساعدة نقدية عامة – مرضى السرطان')).toBe('General Cash Assistance / مساعدة نقدية عامة');
    expect(await shown('مساعدة نقدية عامة – مرضى السرطان (General Cash Assistance – Cancer Patients) – يناير 2031')).toBe('مساعدة نقدية عامة (General Cash Assistance) – يناير 2031');
  });

  it('a family sees the neutral name, on its programs and its next distribution', async () => {
    const p = await program('gca_c');
    const f = await family({ program: p });
    const by = (await one(`insert into users (email, name_en) values ('a@example.org','A') returning id`)).id;
    await a(`insert into digital_ids (country_id, household_id, token_hash, kind, holder_person_id, holder_role, issued_by) values ($1,$2,sha256('t'::bytea),'digital',$3,'head',$4)`, [eg, f.hh, f.head, by]);
    for (const title of ['General Cash Assistance – Cancer Patients – January 2031', 'Cancer families, January', 'مساعدة نقدية عامة – مرضى السرطان – يناير 2031']) {
      const d = await distribution(p, 'pending', title);
      await a(`insert into distribution_recipients (country_id, distribution_id, household_id) values ($1,$2,$3)`, [eg, d, f.hh]);
      await a(`update distributions set status = 'scheduled' where id = $1`, [d]);
    }
    const card = (await one(`select app.public_digital_id_at(sha256('t'::bytea), '2031-01-01') as c`)).c;
    expect(card.programs).toEqual([{ nameEn: 'General Cash Assistance', nameAr: 'مساعدة نقدية عامة' }]);
    expect(card.nextDistributions.map((d: Row) => d.name).sort()).toEqual(['General Cash Assistance', 'General Cash Assistance – January 2031', 'مساعدة نقدية عامة – يناير 2031'].sort());
    expect(JSON.stringify(card)).not.toMatch(/ancer|سرطان/);
  });

  it('only staff with medical access see a suggestion for a program whose rules read medical answers', async () => {
    const f = await family();
    const med = await program('med');
    const widows = await program('gca_w');
    for (const p of [med, widows]) {
      await a(`insert into review_items (country_id, kind, household_id, program_id) values ($1,'program_suggestion',$2,$3)`, [eg, f.hh, p]);
      await a(`insert into program_suggestions (household_id, program_id, country_id, status, facts_hash) values ($1,$2,$3,'known','x')`, [f.hh, p, eg]);
    }
    const seen = async (table: 'review_items' | 'program_suggestions', medical: boolean) => {
      const api = db.asRole('app_api', [eg]);
      return api.transaction().execute(async (tx) => {
        await sql`select set_config('app.medical_country_ids', ${medical ? eg : ''}, true)`.execute(tx);
        return (await sql<{ program_id: string }>`select program_id from ${sql.table(table)} where household_id = ${f.hh}::uuid`.execute(tx)).rows.map((r) => r.program_id).sort();
      });
    };
    for (const t of ['review_items', 'program_suggestions'] as const) {
      expect(await seen(t, false)).toEqual([widows]);
      expect(await seen(t, true)).toEqual([med, widows].sort());
    }
  });

  it('knows the same medical rule fields as the shared list', async () => {
    const p = await program('gca');
    for (const field of [...MEDICAL_RULE_FIELDS, 'needsRent', 'tags']) {
      await a(`insert into program_rules (program_id, rules) values ($1, $2) on conflict (program_id) do update set rules = excluded.rules`, [p, JSON.stringify([{ field, op: 'is', value: true }])]);
      expect({ field, medical: (await one(`select app.program_reads_medical($1) as m`, [p])).m }).toEqual({ field, medical: MEDICAL_RULE_FIELDS.includes(field) });
    }
    await a(`delete from program_rules where program_id = $1`, [p]);
  });

  it('gives the suggestion job the answer to "Would you rent?"', async () => {
    const said = (wouldRent?: string) => family({ housing: { type: 'displaced', ...(wouldRent ? { answers: { wouldRent } } : {}) } });
    const homes = [await said('yes'), await said('no'), await said('unsure'), await said()];
    const rows = (await sql<Row>`select id, would_rent from app.suggestion_households(null, 1000)`.execute(db.asRole('app_worker'))).rows;
    expect(homes.map((x) => rows.find((r) => r.id === x.hh)!.would_rent)).toEqual([true, false, null, null]);
  });
});
