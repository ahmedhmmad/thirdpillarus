import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { sql } from 'kysely';
import { startTestDb, type TestDb } from '@bms/test-db';

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

async function admin<T extends pg.QueryResultRow>(url: string, text: string, params: unknown[] = [], user?: string): Promise<T[]> {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try {
    // An event insert needs the logging user (0032 sets created_by from it).
    if (user) await c.query(`select set_config('app.user_id', $1, false)`, [user]);
    return (await c.query<T>(text, params)).rows;
  } finally {
    await c.end();
  }
}

describe('assistance events schema', () => {
  let db: TestDb;
  let gz: string, wb: string;
  let hhGz: string, pGz: string, hhWb: string, pWb: string, program: string, rate: string;
  const U = '00000000-0000-0000-0000-000000000001';

  /** Inserts an event as the superuser (RLS bypassed, triggers and checks still apply). */
  const event = (over: Record<string, unknown> = {}) => {
    const v: Record<string, unknown> = {
      country_id: gz, household_id: hhGz, person_id: pGz, collected_by_person_id: pGz, program_id: program,
      type: 'food_parcel', method: 'cash', amount_minor: 55500, currency: 'ILS', fund: 'sadaqah', funding_source: 'pool',
      event_date: '2031-03-10', flag_pending_rate: true, ...over,
    };
    const cols = Object.keys(v);
    return admin<Row>(db.url, `insert into assistance_events (${cols.join(', ')}) values (${cols.map((_, i) => `$${i + 1}`).join(', ')}) returning *`, Object.values(v), U);
  };
  /** A reversal request for a pool event, approved by a Country Manager V who did not log it (0032: needed to mark it reversed). */
  const V = '00000000-0000-0000-0000-000000000002';
  const approvedRequest = async (eventId: string) => {
    const r = await sql<Row>`insert into reversal_requests (country_id, target, event_id, reason, needs_manager, needs_finance)
      values (${gz}::uuid, 'event', ${eventId}::uuid, 'reversal for the test', false, false) returning id`.execute(db.asRole('app_api', [gz], U));
    await sql`select app.decide_reversal(${r.rows[0]!.id}::uuid, 'manager', 'approve', null)`.execute(db.asRole('app_api', [gz], V));
  };

  beforeAll(async () => {
    db = await startTestDb();
    await db.migrate();
    const c = await admin<Row>(db.url, `select id, code from countries where code in ('GZ','WB')`);
    gz = c.find((r) => r.code === 'GZ')!.id;
    wb = c.find((r) => r.code === 'WB')!.id;
    const hh = async (country: string) => (await admin<Row>(db.url, `insert into households (country_id, status, intake_source, preferred_language) values ($1,'active','staff','ar') returning id`, [country]))[0]!.id as string;
    const person = async (country: string, h: string) => (await admin<Row>(db.url, `insert into persons (country_id, household_id, role_in_household, name_en) values ($1,$2,'head','P') returning id`, [country, h]))[0]!.id as string;
    hhGz = await hh(gz); pGz = await person(gz, hhGz);
    hhWb = await hh(wb); pWb = await person(wb, hhWb);
    program = (await admin<Row>(db.url, `insert into programs (code, name_ar, name_en) values ('FOOD','f','Food') returning id`))[0]!.id;
    // A superseded rate whose confirmed correction is the one that counts.
    const old = (await admin<Row>(db.url, `insert into rates (rate_date, currency, usd_per_unit, source, status) values ('2031-03-01','ILS',0.3,'manual','confirmed') returning id`))[0]!.id;
    rate = (await admin<Row>(db.url, `insert into rates (rate_date, currency, usd_per_unit, source, status, supersedes_id) values ('2031-03-01','ILS',0.2702702703,'manual','confirmed',$1) returning id`, [old]))[0]!.id;
    // Later than the event date: never used for it.
    await admin(db.url, `insert into rates (rate_date, currency, usd_per_unit, source, status) values ('2031-03-11','ILS',0.5,'manual','confirmed')`);
  });
  afterAll(() => db?.stop());

  it('gives app_api no UPDATE or DELETE, and nothing to the worker', async () => {
    const [e] = await event();
    const api = db.asRole('app_api', [gz], U);
    await expect(sql`update assistance_events set amount_minor = 1 where id = ${e!.id}::uuid`.execute(api)).rejects.toThrow(/permission denied/);
    await expect(sql`delete from assistance_events where id = ${e!.id}::uuid`.execute(api)).rejects.toThrow(/permission denied/);
    await expect(sql`truncate assistance_events`.execute(api)).rejects.toThrow(/permission denied/);
    await expect(sql`update event_resolutions set reason = 'x'`.execute(api)).rejects.toThrow(/permission denied/);
    await expect(sql`insert into event_resolutions (country_id, event_id, flag, reason) values (${gz}::uuid, ${e!.id}::uuid, 'duplicate', 'forged')`.execute(api)).rejects.toThrow(/permission denied/);
    await expect(sql`select 1 from assistance_events`.execute(db.asRole('app_worker'))).rejects.toThrow(/permission denied/);
  });

  it('refuses every change outside the definer functions, even for the owner and with the setting forged', async () => {
    const [e] = await event();
    await expect(admin(db.url, `update assistance_events set amount_minor = 1 where id = $1`, [e!.id])).rejects.toMatchObject({ code: '42501' });
    await expect(admin(db.url, `update assistance_events set flag_pending_rate = false where id = $1`, [e!.id])).rejects.toMatchObject({ code: '42501' });
    await expect(admin(db.url, `begin; select set_config('app.flag_resolution','on',true); update assistance_events set amount_minor = 1 where id = '${e!.id}'; commit;`)).rejects.toMatchObject({ code: '42501' });
    await expect(admin(db.url, `begin; select set_config('app.reversal','on',true); update assistance_events set flag_duplicate = true where id = '${e!.id}'; commit;`)).rejects.toMatchObject({ code: '42501' });
    await expect(admin(db.url, `delete from assistance_events where id = $1`, [e!.id])).rejects.toMatchObject({ code: '42501' });
    await expect(admin(db.url, `truncate assistance_events cascade`)).rejects.toMatchObject({ code: '42501' });
  });

  it('enforces the row checks', async () => {
    await expect(event({ amount_minor: 0 })).rejects.toThrow(/check constraint/);
    await expect(event({ amount_minor: -5 })).rejects.toThrow(/check constraint/);
    await expect(event({ funding_source: 'held_trust', fund: 'sadaqah' })).rejects.toThrow(/check constraint/);
    await expect(event({ fund: 'zakat' })).rejects.toThrow(/check constraint/); // zakat needs eligibility_id or needs_review
    await expect(event({ fund: 'zakat', flag_needs_review: true })).resolves.toHaveLength(1);
    await expect(event({ type: 'bogus' })).rejects.toThrow(/check constraint/);
    await expect(event({ type: 'other' })).rejects.toThrow(/check constraint/);
    await expect(event({ method: 'in_kind' })).rejects.toThrow(/check constraint/);
    await expect(event({ method: 'in_kind', item: 'Blanket', quantity: 2 })).resolves.toHaveLength(1);
    await expect(event({ currency: 'XXX' })).rejects.toThrow(/foreign key/);
    await expect(event({ person_id: pWb })).rejects.toThrow(/foreign key/); // person of another country
    await expect(event({ usd_amount_minor: 15000 })).rejects.toThrow(/check constraint/); // usd value without a rate
  });

  it('insert: flag_pending_rate must equal (rate_id is null), and a new event is recorded', async () => {
    await expect(event({ flag_pending_rate: false })).rejects.toMatchObject({ code: '23514' });
    await expect(event({ rate_id: rate, usd_per_unit: '0.2702702703', usd_amount_minor: 15000, flag_pending_rate: true })).rejects.toMatchObject({ code: '23514' });
    await expect(event({ status: 'reversed' })).rejects.toMatchObject({ code: '23514' });
    const [ok] = await event({ rate_id: rate, usd_per_unit: '0.2702702703', usd_amount_minor: 15000, flag_pending_rate: false });
    // A reversal copies the original's rate and negates amounts.
    const [rev] = await event({ amount_minor: -55500, reverses_event_id: ok!.id, rate_id: rate, usd_per_unit: '0.2702702703', usd_amount_minor: -15000, flag_pending_rate: false });
    expect(rev!.status).toBe('recorded');
    await expect(event({ amount_minor: -55500, reverses_event_id: ok!.id, rate_id: rate, usd_per_unit: '0.2702702703', usd_amount_minor: -15000, flag_pending_rate: false })).rejects.toThrow(/duplicate key/);
  });

  it('app_api inserts in its own country only', async () => {
    const api = db.asRole('app_api', [gz], U);
    const ins = (country: string, hh: string, p: string) => sql<Row>`insert into assistance_events (country_id, household_id, person_id, collected_by_person_id, program_id, type, method, amount_minor, currency, fund, funding_source, event_date, flag_pending_rate)
      values (${country}::uuid, ${hh}::uuid, ${p}::uuid, ${p}::uuid, ${program}::uuid, 'rent', 'cash', 100, 'ILS', 'sadaqah', 'pool', '2031-03-10', true) returning created_by, source, status`.execute(api);
    const r = await ins(gz, hhGz, pGz);
    expect(r.rows[0]).toEqual({ created_by: U, source: 'web', status: 'recorded' });
    await expect(ins(wb, hhWb, pWb)).rejects.toThrow(/row-level security/);
  });

  it('resolve_event_flag(pending_rate) stores the confirmed rate once, half-even, with a resolution row and a business audit', async () => {
    const [e] = await event();
    const api = db.asRole('app_api', [gz], U);
    await sql`select app.resolve_event_flag(${e!.id}::uuid, 'pending_rate', 'rate entered')`.execute(api);
    const [after] = await admin<Row>(db.url, `select flag_pending_rate, rate_id, usd_per_unit::text, usd_amount_minor::text from assistance_events where id = $1`, [e!.id]);
    expect(after).toEqual({ flag_pending_rate: false, rate_id: rate, usd_per_unit: '0.2702702703', usd_amount_minor: '15000' });
    const res = await sql<Row>`select country_id, flag, reason, usd_amount_minor::text as usd, rate_id, resolved_by from event_resolutions where event_id = ${e!.id}::uuid`.execute(api);
    expect(res.rows).toEqual([{ country_id: gz, flag: 'pending_rate', reason: 'rate entered', usd: '15000', rate_id: rate, resolved_by: U }]);
    const audit = await admin<Row>(db.url, `select reason, context from audit_log where kind = 'business' and action = 'event_flag_cleared' and context ->> 'eventId' = $1`, [e!.id]);
    expect(audit).toHaveLength(1);
    expect(audit[0]!.context).toMatchObject({ countryId: gz, flag: 'pending_rate', usdAmountMinor: '15000', rateId: rate });
    await expect(sql`select app.resolve_event_flag(${e!.id}::uuid, 'pending_rate', 'again')`.execute(api)).rejects.toThrow(/flag not set/);
    expect((await admin<Row>(db.url, `select count(*)::int n from event_resolutions where event_id = $1`, [e!.id]))[0]!.n).toBe(1);
  });

  it('the resolution setting does not outlive the function within the transaction', async () => {
    const [e] = await event({ flag_duplicate: true, duplicate_reason: 'r' });
    await expect(admin(db.url, `begin; select app.resolve_event_flag_internal('${e!.id}', 'duplicate', 'ok', null); update assistance_events set flag_pending_rate = false where id = '${e!.id}'; commit;`))
      .rejects.toThrow(/change only through app.resolve_event_flag/);
  });

  it('rounds half to even and uses JOD minor digits', async () => {
    await admin(db.url, `insert into rates (rate_date, currency, usd_per_unit, source, status) values ('2031-03-01','JOD',1.41,'manual','confirmed')`);
    // 1.005 JOD * 1.41 = 1.41705 USD -> 142 cents; 0.0125 USD exact halves go to even.
    const r = await admin<Row>(db.url, `select app.usd_minor(1005, 'JOD', 1.41)::text a, app.usd_minor(125, 'USD', 0.1)::text b, app.usd_minor(135, 'USD', 0.1)::text c, app.usd_minor(-135, 'USD', 0.1)::text d`);
    expect(r[0]).toEqual({ a: '142', b: '12', c: '14', d: '-14' });
    const [e] = await event({ currency: 'JOD', amount_minor: 1005 });
    await sql`select app.resolve_event_flag(${e!.id}::uuid, 'pending_rate', 'rate entered')`.execute(db.asRole('app_api', [gz], U));
    expect((await admin<Row>(db.url, `select usd_amount_minor::int u from assistance_events where id = $1`, [e!.id]))[0]!.u).toBe(142);
  });

  it('refuses pending_rate when no confirmed rate exists on or before the event date, and other flags without a rate', async () => {
    const [e] = await event({ currency: 'EGP' });
    const api = db.asRole('app_api', [gz], U);
    await expect(sql`select app.resolve_event_flag(${e!.id}::uuid, 'pending_rate', 'x')`.execute(api)).rejects.toThrow(/no_rate/);
    const [d] = await event({ flag_duplicate: true, duplicate_reason: 'second parcel' });
    await expect(sql`select app.resolve_event_flag(${d!.id}::uuid, 'bogus', 'x')`.execute(api)).rejects.toThrow(/invalid_flag/);
    await expect(sql`select app.resolve_event_flag(${d!.id}::uuid, 'duplicate', '  ')`.execute(api)).rejects.toThrow(/reason_required/);
    await sql`select app.resolve_event_flag(${d!.id}::uuid, 'duplicate', 'checked: two parcels were due')`.execute(api);
    const [after] = await admin<Row>(db.url, `select flag_duplicate, flag_pending_rate, usd_amount_minor from assistance_events where id = $1`, [d!.id]);
    expect(after).toEqual({ flag_duplicate: false, flag_pending_rate: true, usd_amount_minor: null });
  });

  it('a GZ session cannot see, resolve or reverse a WB event', async () => {
    const [e] = await event({ country_id: wb, household_id: hhWb, person_id: pWb, collected_by_person_id: pWb });
    const gzApi = db.asRole('app_api', [gz], U);
    expect((await sql`select id from assistance_events where id = ${e!.id}::uuid`.execute(gzApi)).rows).toEqual([]);
    await expect(sql`select app.resolve_event_flag(${e!.id}::uuid, 'pending_rate', 'x')`.execute(gzApi)).rejects.toMatchObject({ code: '42501' });
    await expect(sql`select app.mark_event_reversed(${e!.id}::uuid)`.execute(gzApi)).rejects.toThrow(/not found/);
    const wbApi = db.asRole('app_api', [wb], U);
    expect((await sql`select id from assistance_events where id = ${e!.id}::uuid`.execute(wbApi)).rows).toHaveLength(1);
    await sql`select app.resolve_event_flag(${e!.id}::uuid, 'pending_rate', 'x')`.execute(wbApi);
    expect((await sql`select 1 from event_resolutions where event_id = ${e!.id}::uuid`.execute(gzApi)).rows).toEqual([]);
    expect((await sql`select 1 from event_resolutions where event_id = ${e!.id}::uuid`.execute(wbApi)).rows).toHaveLength(1);
  });

  it('mark_event_reversed needs an approved request and a mirroring reversal row, and refuses a reversal row', async () => {
    const [e] = await event();
    const api = db.asRole('app_api', [gz], U);
    // no request at all
    await expect(sql`select app.mark_event_reversed(${e!.id}::uuid)`.execute(api)).rejects.toThrow(/not_approved/);
    await approvedRequest(e!.id);
    await expect(sql`select app.mark_event_reversed(${e!.id}::uuid)`.execute(api)).rejects.toThrow(/reversal_missing/);
    const [rev] = await event({ amount_minor: -55500, reverses_event_id: e!.id });
    await expect(sql`select app.mark_event_reversed(${rev!.id}::uuid)`.execute(api)).rejects.toThrow(/reversal_not_reversible/);
    // A reversal row whose amount does not negate the original does not count.
    const [e2] = await event();
    await approvedRequest(e2!.id);
    await event({ amount_minor: -1, reverses_event_id: e2!.id });
    await expect(sql`select app.mark_event_reversed(${e2!.id}::uuid)`.execute(api)).rejects.toThrow(/reversal_mismatch/);
    expect((await admin<Row>(db.url, `select status from assistance_events where id = any($1)`, [[e!.id, rev!.id, e2!.id]])).map((r) => r.status)).toEqual(['recorded', 'recorded', 'recorded']);
  });

  it('mark_event_reversed sets status once and is closed to the worker', async () => {
    const [e] = await event();
    const api = db.asRole('app_api', [gz], U);
    await approvedRequest(e!.id);
    await event({ amount_minor: -55500, reverses_event_id: e!.id });
    await sql`select app.mark_event_reversed(${e!.id}::uuid)`.execute(api);
    expect((await admin<Row>(db.url, `select status from assistance_events where id = $1`, [e!.id]))[0]!.status).toBe('reversed');
    await expect(sql`select app.mark_event_reversed(${e!.id}::uuid)`.execute(api)).rejects.toThrow(/already_reversed/);
    await expect(sql`select app.mark_event_reversed(${e!.id}::uuid)`.execute(db.asRole('app_worker'))).rejects.toThrow(/permission denied/);
    // Without the definer, even the owner cannot flip status back.
    await expect(admin(db.url, `begin; select set_config('app.reversal','on',true); update assistance_events set status = 'recorded' where id = '${e!.id}'; commit;`)).rejects.toMatchObject({ code: '42501' });
  });

  it('resolve_event_flag needs a country scope holding the event; the internal function and the worker get no execute', async () => {
    const [e] = await event({ flag_duplicate: true, duplicate_reason: 'r' });
    await expect(sql`select app.resolve_event_flag(${e!.id}::uuid, 'duplicate', 'x')`.execute(db.asRole('app_api', [], U))).rejects.toMatchObject({ code: '42501' });
    await expect(sql`select app.resolve_event_flag(gen_random_uuid(), 'duplicate', 'x')`.execute(db.asRole('app_api', [gz], U))).rejects.toMatchObject({ code: '42501' });
    await expect(sql`select app.resolve_event_flag_internal(${e!.id}::uuid, 'duplicate', 'x', null)`.execute(db.asRole('app_api', [gz], U))).rejects.toThrow(/permission denied for function/);
    const worker = db.asRole('app_worker');
    await expect(sql`select app.resolve_event_flag(${e!.id}::uuid, 'duplicate', 'x')`.execute(worker)).rejects.toThrow(/permission denied for function/);
    await expect(sql`select app.resolve_event_flag_internal(${e!.id}::uuid, 'duplicate', 'x', null)`.execute(worker)).rejects.toThrow(/permission denied for function/);
    expect((await admin<Row>(db.url, `select flag_duplicate from assistance_events where id = $1`, [e!.id]))[0]!.flag_duplicate).toBe(true);
  });

  it('USD uses an implicit rate of 1: usd = amount, no rates row, never pending', async () => {
    const [u] = await event({ currency: 'USD', amount_minor: 12345, flag_pending_rate: false, usd_per_unit: '1', usd_amount_minor: 12345 });
    expect([u!.rate_id, u!.usd_per_unit, u!.usd_amount_minor, u!.flag_pending_rate]).toEqual([null, '1.0000000000', '12345', false]);
    await expect(event({ currency: 'USD', amount_minor: 100, flag_pending_rate: true })).rejects.toThrow(/check constraint/);
    await expect(event({ currency: 'USD', amount_minor: 100, flag_pending_rate: false })).rejects.toMatchObject({ code: '23514' }); // no USD value at all
    await expect(event({ currency: 'USD', amount_minor: 100, flag_pending_rate: false, usd_amount_minor: 100 })).rejects.toMatchObject({ code: '23514' }); // no usd_per_unit
    await expect(event({ currency: 'USD', amount_minor: 100, flag_pending_rate: true, usd_per_unit: '1', usd_amount_minor: 100 })).rejects.toThrow(/check constraint/);
    await expect(event({ currency: 'USD', amount_minor: 100, flag_pending_rate: false, usd_per_unit: '1', usd_amount_minor: 99 })).rejects.toThrow(/check constraint/);
    await expect(event({ currency: 'USD', amount_minor: 100, flag_pending_rate: false, usd_per_unit: '1', usd_amount_minor: 100, rate_id: rate })).rejects.toThrow(/check constraint/);
    // its reversal copies the implicit rate and negates
    const [rev] = await event({ currency: 'USD', amount_minor: -12345, reverses_event_id: u!.id, flag_pending_rate: false, usd_per_unit: '1', usd_amount_minor: -12345 });
    expect(rev!.usd_amount_minor).toBe('-12345');
    await expect(sql`select app.resolve_event_flag(${u!.id}::uuid, 'pending_rate', 'x')`.execute(db.asRole('app_api', [gz], U))).rejects.toThrow(/flag not set/);
  });

  it('event_resolutions rows are immutable', async () => {
    await expect(admin(db.url, `update event_resolutions set reason = 'x'`)).rejects.toMatchObject({ code: '42501' });
    await expect(admin(db.url, `delete from event_resolutions`)).rejects.toMatchObject({ code: '42501' });
    await expect(admin(db.url, `truncate event_resolutions`)).rejects.toMatchObject({ code: '42501' });
  });

  it('seeds wakalah scope uses, the proof_of_delivery type, and programs.one_off', async () => {
    const api = db.asRole('app_api', [gz], U);
    const uses = (await sql<Row>`select scope, count(*)::int n, array_agg(distinct event_type order by event_type) types from wakalah_scope_uses group by scope order by scope`.execute(api)).rows;
    expect(uses).toEqual([
      { scope: 'orphan', n: 25, types: ['education', 'food_parcel', 'monthly_cash', 'sponsorship_stipend', 'winter_kit'] },
      { scope: 'other', n: 5, types: ['other'] },
      { scope: 'rent', n: 5, types: ['rent'] },
      { scope: 'school', n: 5, types: ['education'] },
    ]);
    expect((await sql<Row>`select distinct method from wakalah_scope_uses order by method`.execute(api)).rows.map((r) => r.method))
      .toEqual(['bank_transfer', 'cash', 'in_kind', 'mobile_wallet', 'voucher']);
    expect((await sql<Row>`select name_en, area from document_types where area = 'assistance'`.execute(api)).rows).toEqual([{ name_en: 'Proof of Delivery', area: 'assistance' }]);
    expect((await sql<Row>`select one_off from programs where id = ${program}::uuid`.execute(api)).rows).toEqual([{ one_off: false }]);
  });

  it('a proof_of_delivery document is visible to a records session in its country; medical rows stay gated', async () => {
    const [t] = await admin<Row>(db.url, `select id from document_types where area = 'assistance'`);
    const [m] = await admin<Row>(db.url, `select id from document_types where area = 'medical' limit 1`);
    const doc = (type: string, area: string) => admin<Row>(db.url, `insert into documents (country_id, household_id, person_id, document_type_id, area, status, missing_reason) values ($1,$2,$3,$4,$5,'missing','lost') returning id`, [gz, hhGz, pGz, type, area]);
    const [d] = await doc(t!.id, 'assistance');
    const [med] = await doc(m!.id, 'medical');
    // A records user: country scope, no medical countries.
    const records = db.asRole('app_api', [gz], U);
    expect((await sql`select id from documents where id = ${d!.id}::uuid`.execute(records)).rows).toHaveLength(1);
    expect((await sql`select id from documents where id = ${med!.id}::uuid`.execute(records)).rows).toEqual([]);
    expect((await sql`select id from documents where id = ${d!.id}::uuid`.execute(db.asRole('app_api', [wb], U))).rows).toEqual([]);
    const withMedical = db.asRole('app_api', [gz], U);
    await sql`select set_config('app.medical_country_ids', ${gz}, false)`.execute(withMedical);
    expect((await sql`select id from documents where id = ${med!.id}::uuid`.execute(withMedical)).rows).toHaveLength(1);
    await event({ proof_document_id: d!.id });
  });

  it('RLS (forced) and the audit trigger are attached to both tables', async () => {
    const r = await admin<Row>(db.url, `select c.relname, c.relrowsecurity, c.relforcerowsecurity,
        exists (select 1 from pg_trigger t where t.tgrelid = c.oid and t.tgname = 'audit_row') audited
      from pg_class c where c.relname in ('assistance_events','event_resolutions') order by c.relname`);
    expect(r).toEqual([
      { relname: 'assistance_events', relrowsecurity: true, relforcerowsecurity: true, audited: true },
      { relname: 'event_resolutions', relrowsecurity: true, relforcerowsecurity: true, audited: true },
    ]);
  });
});
