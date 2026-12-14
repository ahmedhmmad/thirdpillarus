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

/** 0035: app.ledger_counters (plan call 14) and app.person_ids_by_name (the ledger holders search). */
describe('ledger counters and person name search (0035)', () => {
  let db: TestDb;
  let gz: string, wb: string;

  const household = async (country: string, status = 'active') =>
    (await admin(db.url, `insert into households (country_id, status, intake_source, preferred_language) values ($1,$2,'staff','ar') returning id`, [country, status]))[0]!.id as string;
  const person = async (country: string, hh: string, nameAr: string | null = 'س', nameEn: string | null = null) =>
    (await admin(db.url, `insert into persons (country_id, household_id, role_in_household, name_ar, name_en) values ($1,$2,'head',$3,$4) returning id`,
      [country, hh, nameAr, nameEn]))[0]!.id as string;
  const wakalah = (country: string, p: string, from: string, until: string | null) =>
    admin(db.url, `insert into wakalah_authorizations (country_id, person_id, signed_by_person_id, scopes, wording_version, consent_method, staff_user_id, valid_from, valid_until)
                   values ($1,$2,$2,array['orphan'],'v1','signature',gen_random_uuid(),$3,$4) returning id`, [country, p, from, until]);
  const eligible = async (country: string, p: string, status = 'eligible', validTo: string | null = null) => {
    const [a] = await admin(db.url, `insert into zakat_assessments (country_id, person_id, answers, outcome, change_reason_kind) values ($1,$2,'{}',$3,'intake') returning id`,
      [country, p, status]);
    await admin(db.url, `insert into zakat_eligibility_determinations (country_id, person_id, status, valid_from, valid_to, assessment_id) values ($1,$2,$3,$4,$5,$6)`,
      [country, p, status, validTo ? '2019-01-01' : new Date(), validTo, a!.id]);
  };
  const today = async (country: string) =>
    (await admin(db.url, `select to_char((now() at time zone time_zone)::date, 'YYYY-MM-DD') as d from countries where id = $1`, [country]))[0]!.d as string;
  const plus = (d: string, days: number) => new Date(Date.parse(`${d}T00:00:00Z`) + days * 86400000).toISOString().slice(0, 10);
  const counters = async (country: string, sessionCountries = [country]) =>
    (await sql<Row>`select * from app.ledger_counters(${country}::uuid)`.execute(db.asRole('app_api', sessionCountries))).rows[0]!;

  beforeAll(async () => {
    db = await startTestDb();
    await db.migrate();
    gz = (await admin(db.url, `select id from countries where code = 'GZ'`))[0]!.id;
    wb = (await admin(db.url, `select id from countries where code = 'WB'`))[0]!.id;
  });
  afterAll(() => db?.stop());

  it('are definers pinned to pg_catalog, executable by app_api only', async () => {
    const def = await admin(db.url, `select proname, prosecdef, proconfig from pg_proc where proname in ('ledger_counters', 'person_ids_by_name') order by 1`);
    expect(def).toEqual([
      { proname: 'ledger_counters', prosecdef: true, proconfig: ['search_path=pg_catalog'] },
      { proname: 'person_ids_by_name', prosecdef: true, proconfig: expect.arrayContaining(['search_path=pg_catalog', 'pg_trgm.strict_word_similarity_threshold=0.5']) },
    ]);
    const grants = await admin(db.url, `
      select r.rolname, has_function_privilege(r.rolname, 'app.ledger_counters(uuid)', 'execute') as counters,
             has_function_privilege(r.rolname, 'app.person_ids_by_name(uuid, text)', 'execute') as search
      from pg_roles r where r.rolname in ('app_api', 'app_worker', 'app_hooks', 'app_public') order by 1`);
    expect(grants).toEqual([
      { rolname: 'app_api', counters: true, search: true },
      { rolname: 'app_hooks', counters: false, search: false },
      { rolname: 'app_public', counters: false, search: false },
      { rolname: 'app_worker', counters: false, search: false },
    ]);
  });

  it('a household history keyset index exists', async () => {
    const [ix] = await admin(db.url, `select indexdef from pg_indexes where indexname = 'assistance_events_household'`);
    expect(ix!.indexdef).toMatch(/\(country_id, household_id, event_date DESC, id DESC\)/);
  });

  it('ledger_counters refuses a country outside the session with 42501', async () => {
    await expect(sql`select * from app.ledger_counters(${gz}::uuid)`.execute(db.asRole('app_api', [wb]))).rejects.toMatchObject({ code: '42501' });
    await expect(sql`select * from app.ledger_counters(${null}::uuid)`.execute(db.asRole('app_api', [wb]))).rejects.toMatchObject({ code: '42501' });
  });

  it('counts active and expiring wakalahs, the eligible persons with none, and open held balances per currency', async () => {
    const d = await today(wb);
    const before = await counters(wb);
    expect(before).toEqual({ active_wakalahs: 0, expiring_30_days: 0, missing_needed: 0, held: [] });

    const hh = await household(wb);
    const open = await person(wb, hh);              // active, open-ended
    const soon = await person(wb, hh);              // active, ends in 30 days
    const later = await person(wb, hh);             // active, ends in 31 days
    const future = await person(wb, hh);            // starts tomorrow: not active
    const revoked = await person(wb, hh);           // revoked: not active
    await wakalah(wb, open, '2020-01-01', null);
    await wakalah(wb, soon, '2020-01-01', plus(d, 30));
    await wakalah(wb, later, '2020-01-01', plus(d, 31));
    await wakalah(wb, future, plus(d, 1), null);
    const [rw] = await wakalah(wb, revoked, '2020-01-01', null);
    await admin(db.url, `update wakalah_authorizations set revoked_at = now(), revoked_by = gen_random_uuid(), revoke_reason = 'moved' where id = $1`, [rw!.id]);
    // another country's wakalah never counts
    await wakalah(gz, await person(gz, await household(gz)), '2020-01-01', null);

    // missing, needed: eligible + active household + no wakalah in force or signed to start later
    const eligibleNone = await person(wb, hh);
    const eligibleExpired = await person(wb, hh);
    const notEligible = await person(wb, hh);
    const inactiveHousehold = await person(wb, await household(wb, 'inactive'));
    for (const p of [eligibleNone, open, future, inactiveHousehold]) await eligible(wb, p);
    await eligible(wb, eligibleExpired, 'eligible', '2020-01-01');
    await eligible(wb, notEligible, 'not_eligible_nisab');

    // held: open accounts summed per currency; a closed account and a zero sum are left out
    const acct = (p: string, currency: string, minor: number, closed = false) =>
      admin(db.url, `insert into ledger_accounts (country_id, kind, person_id, currency, balance_minor, closed_at) values ($1,'held',$2,$3,$4,$5)`,
        [wb, p, currency, minor, closed ? new Date() : null]);
    await acct(open, 'USD', 32400);
    await acct(soon, 'USD', 100);
    await acct(later, 'JOD', 1250500);
    await acct(soon, 'ILS', 0);
    await acct(revoked, 'EGP', 0, true);

    expect(await counters(wb)).toEqual({
      // missing: eligibleNone only; not open (active), future (a wakalah signed to start tomorrow is not missing),
      // eligibleExpired, notEligible or inactiveHousehold
      active_wakalahs: 3, expiring_30_days: 1, missing_needed: 1,
      held: [{ currency: 'JOD', minor: '1250500' }, { currency: 'USD', minor: '32500' }],
    });
  });

  it('person_ids_by_name finds persons (not households) by any name word, folded, inside the session scope', async () => {
    const hh = await household(gz);
    const fatima = await person(gz, hh, 'فاطمة احمد', 'Fatima Ahmad');
    await person(gz, hh, 'زينب احمد', 'Zainab Ahmad');
    const other = await person(wb, await household(wb), 'فاطمة سالم', null);
    const find = async (country: string, q: string, session = [country]) =>
      (await sql<{ id: string }>`select app.person_ids_by_name(${country}::uuid, ${q}) as id`.execute(db.asRole('app_api', session))).rows.map((r) => r.id);
    expect(await find(gz, 'فاطمه')).toEqual([fatima]);
    expect(await find(gz, 'fatima')).toEqual([fatima]);
    expect(await find(wb, 'فاطمه')).toEqual([other]);
    expect(await find(gz, 'فاطمه', [wb])).toEqual([]);
    expect(await find(gz, 'ف')).toEqual([]);
  });
});
