import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { sql, type Kysely } from 'kysely';
import { startTestDb, type TestDb } from '@bms/test-db';

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

/** Runs one statement as the superuser (RLS bypassed, triggers apply), with app.user_id set when `user` is given. */
async function admin<T extends pg.QueryResultRow>(url: string, text: string, params: unknown[] = [], user?: string): Promise<T[]> {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try {
    if (user) await c.query(`select set_config('app.user_id', $1, false)`, [user]);
    return (await c.query<T>(text, params)).rows;
  } finally {
    await c.end();
  }
}

describe('reversal requests schema', () => {
  let db: TestDb;
  let gz: string, wb: string, hh: string, p: string, program: string;
  const LOGGER = '00000000-0000-0000-0000-00000000000a';
  const CM = '00000000-0000-0000-0000-00000000000b';
  const FIN = '00000000-0000-0000-0000-00000000000c';
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const as = (user: string, countries = [gz]): Kysely<any> => db.asRole('app_api', countries, user);

  /** An event logged by LOGGER (superuser insert, app.user_id set). */
  const event = async (over: Record<string, unknown> = {}) => {
    const v: Record<string, unknown> = {
      country_id: gz, household_id: hh, person_id: p, collected_by_person_id: p, program_id: program,
      type: 'food_parcel', method: 'cash', amount_minor: 15000, currency: 'USD', fund: 'sadaqah', funding_source: 'pool',
      event_date: '2031-03-10', usd_per_unit: '1', usd_amount_minor: 15000, ...over,
    };
    const cols = Object.keys(v);
    return (await admin<Row>(db.url, `insert into assistance_events (${cols.join(', ')}) values (${cols.map((_, i) => `$${i + 1}`).join(', ')}) returning *`, Object.values(v), LOGGER))[0]!;
  };
  /** A receipt journal posted by `user` (app_api). */
  const receipt = (user = FIN) => as(user).transaction().execute(async (trx) => {
    const held = (await sql<Row>`select app.ensure_account(${gz}::uuid, 'held', ${p}::uuid, 'USD') as id`.execute(trx)).rows[0]!.id;
    const zr = (await sql<Row>`select app.ensure_account(${gz}::uuid, 'zakat_received', null, 'USD') as id`.execute(trx)).rows[0]!.id;
    const j = (await sql<Row>`insert into ledger_journals (country_id, kind, person_id, donor_ref) values (${gz}::uuid, 'receipt', ${p}::uuid, 'D-1') returning id`.execute(trx)).rows[0]!.id as string;
    await sql`insert into ledger_entries (country_id, journal_id, account_id, currency, amount_minor) values (${gz}::uuid, ${j}::uuid, ${held}::uuid, 'USD', 100), (${gz}::uuid, ${j}::uuid, ${zr}::uuid, 'USD', -100)`.execute(trx);
    return j;
  });
  const request = (user: string, target: 'event' | 'journal', id: string, extra: Record<string, unknown> = {}) => {
    const cols = { country_id: gz, target, [target === 'event' ? 'event_id' : 'journal_id']: id, reason: 'logged by mistake', ...extra };
    return sql<Row>`insert into reversal_requests (${sql.raw(Object.keys(cols).join(', '))}) values (${sql.join(Object.values(cols))}) returning *`.execute(as(user)).then((r) => r.rows[0]!);
  };
  const decide = (user: string, id: string, side: string, decision = 'approve', comment: string | null = null) =>
    sql<Row>`select app.decide_reversal(${id}::uuid, ${side}, ${decision}, ${comment}) as s`.execute(as(user)).then((r) => r.rows[0]!.s as string);

  beforeAll(async () => {
    db = await startTestDb();
    await db.migrate();
    const c = await admin<Row>(db.url, `select id, code from countries where code in ('GZ','WB')`);
    gz = c.find((r) => r.code === 'GZ')!.id;
    wb = c.find((r) => r.code === 'WB')!.id;
    hh = (await admin<Row>(db.url, `insert into households (country_id, status, intake_source, preferred_language) values ($1,'active','staff','ar') returning id`, [gz]))[0]!.id;
    p = (await admin<Row>(db.url, `insert into persons (country_id, household_id, role_in_household, name_en) values ($1,$2,'head','P') returning id`, [gz, hh]))[0]!.id;
    program = (await admin<Row>(db.url, `insert into programs (code, name_ar, name_en) values ('FOOD','f','Food') returning id`))[0]!.id;
  });
  afterAll(() => db?.stop());

  it('assistance_events.created_by is the session user, whatever the insert says; no session user is refused', async () => {
    const e = await event({ created_by: CM });
    expect(e.created_by).toBe(LOGGER);
    await expect(admin(db.url, `insert into assistance_events (country_id, household_id, person_id, collected_by_person_id, program_id, type, method, amount_minor, currency, fund, funding_source, event_date, usd_per_unit, usd_amount_minor)
      values ($1,$2,$3,$3,$4,'rent','cash',100,'USD','sadaqah','pool','2031-03-10',1,100)`, [gz, hh, p, program])).rejects.toMatchObject({ code: '42501' });
    const nn = await admin<Row>(db.url, `select is_nullable from information_schema.columns where table_name = 'assistance_events' and column_name = 'created_by'`);
    expect(nn[0]!.is_nullable).toBe('NO');
  });

  it('the insert sets the requester and the approvals needed from the target (call 10), whatever the insert says', async () => {
    const pool = await event();
    const r = await request(CM, 'event', pool.id, { requested_by: FIN, needs_manager: false, needs_finance: true, status: 'done', manager_approved_by: CM, manager_approved_at: new Date() });
    expect(r).toMatchObject({ requested_by: CM, needs_manager: true, needs_finance: false, status: 'open', manager_approved_by: null, manager_approved_at: null });
    const held = await event({ fund: 'zakat', funding_source: 'held_trust', flag_needs_review: true });
    expect(await request(CM, 'event', held.id)).toMatchObject({ needs_manager: true, needs_finance: true });
    const j = await receipt();
    expect(await request(CM, 'journal', j)).toMatchObject({ needs_manager: false, needs_finance: true });
    await expect(request(CM, 'event', pool.id, { reason: 'short' })).rejects.toThrow(/check constraint/);
  });

  it('one open request per target; a reversal or a journal paying for an event cannot be requested', async () => {
    const e = await event();
    await request(CM, 'event', e.id);
    await expect(request(FIN, 'event', e.id)).rejects.toMatchObject({ code: '23505', constraint: 'reversal_requests_open_event' });
    const rev = await event({ amount_minor: -15000, usd_amount_minor: -15000, reverses_event_id: e.id });
    await expect(request(CM, 'event', rev.id)).rejects.toMatchObject({ code: 'BR422', message: expect.stringMatching(/^reversal_not_reversible/) });
    // a spend journal of an event: reverse the event instead
    await receipt();
    const ev = await event();
    const spend = await as(FIN).transaction().execute(async (trx) => {
      const held = (await sql<Row>`select app.ensure_account(${gz}::uuid, 'held', ${p}::uuid, 'USD') as id`.execute(trx)).rows[0]!.id;
      const paid = (await sql<Row>`select app.ensure_account(${gz}::uuid, 'zakat_paid_out', null, 'USD') as id`.execute(trx)).rows[0]!.id;
      const id = (await sql<Row>`insert into ledger_journals (country_id, kind, person_id, event_id) values (${gz}::uuid, 'spend', ${p}::uuid, ${ev.id}::uuid) returning id`.execute(trx)).rows[0]!.id as string;
      await sql`insert into ledger_entries (country_id, journal_id, account_id, currency, amount_minor) values (${gz}::uuid, ${id}::uuid, ${held}::uuid, 'USD', -1), (${gz}::uuid, ${id}::uuid, ${paid}::uuid, 'USD', 1)`.execute(trx);
      return id;
    });
    await expect(request(CM, 'journal', spend)).rejects.toMatchObject({ code: 'BR422', message: expect.stringMatching(/^use_event/) });
  });

  it('app_api has no UPDATE or DELETE; even the owner changes a request only through the definer functions', async () => {
    const r = await request(CM, 'event', (await event()).id);
    await expect(sql`update reversal_requests set status = 'done' where id = ${r.id}::uuid`.execute(as(CM))).rejects.toThrow(/permission denied/);
    await expect(sql`delete from reversal_requests where id = ${r.id}::uuid`.execute(as(CM))).rejects.toThrow(/permission denied/);
    await expect(admin(db.url, `update reversal_requests set manager_approved_by = $2, manager_approved_at = now() where id = $1`, [r.id, CM])).rejects.toMatchObject({ code: '42501' });
    await expect(admin(db.url, `begin; select set_config('app.reversal_decision','on',true); update reversal_requests set reason = 'something else entirely' where id = '${r.id}'; commit;`)).rejects.toMatchObject({ code: '42501' });
    await expect(admin(db.url, `delete from reversal_requests where id = $1`, [r.id])).rejects.toMatchObject({ code: '42501' });
    await expect(sql`select app.decide_reversal(${r.id}::uuid, 'manager', 'approve', null)`.execute(db.asRole('app_worker'))).rejects.toThrow(/permission denied/);
  });

  it('decide_reversal: nobody decides on their own entry, one person per side, a rejection needs a comment, closed is closed', async () => {
    const held = await event({ fund: 'zakat', funding_source: 'held_trust', flag_needs_review: true });
    const r = await request(LOGGER, 'event', held.id);
    await expect(decide(LOGGER, r.id, 'manager')).rejects.toMatchObject({ code: 'BR403', message: expect.stringMatching(/^own_entry/) });
    expect(await decide(CM, r.id, 'manager')).toBe('open');
    await expect(decide(CM, r.id, 'finance')).rejects.toMatchObject({ code: 'BR403', message: expect.stringMatching(/^same_approver/) });
    await expect(decide(FIN, r.id, 'manager')).rejects.toMatchObject({ code: 'BR409', message: expect.stringMatching(/^side_done/) });
    await expect(decide(FIN, r.id, 'finance', 'reject')).rejects.toMatchObject({ code: 'BR422', message: expect.stringMatching(/^comment_required/) });
    expect(await decide(FIN, r.id, 'finance', 'reject', 'the event was right')).toBe('rejected');
    const [row] = await admin<Row>(db.url, `select status, manager_approved_by, rejected_by, reject_comment from reversal_requests where id = $1`, [r.id]);
    expect(row).toEqual({ status: 'rejected', manager_approved_by: CM, rejected_by: FIN, reject_comment: 'the event was right' });
    await expect(decide(CM, r.id, 'manager')).rejects.toMatchObject({ code: 'BR409', message: expect.stringMatching(/^reversal_closed/) });
    // a rejected request frees the target for a new one
    await request(CM, 'event', held.id);
    // another country's session does not see it
    await expect(sql`select app.decide_reversal(${r.id}::uuid, 'manager', 'approve', null)`.execute(as(CM, [wb]))).rejects.toMatchObject({ code: 'P0002' });
  });

  it('complete_reversal closes a fully approved request only once its reversal rows exist', async () => {
    const e = await event();
    const r = await request(LOGGER, 'event', e.id);
    await expect(sql`select app.complete_reversal(${r.id}::uuid, null, null)`.execute(as(CM))).rejects.toMatchObject({ code: 'BR409', message: expect.stringMatching(/^not_approved/) });
    expect(await decide(CM, r.id, 'manager')).toBe('ready');
    await expect(sql`select app.complete_reversal(${r.id}::uuid, null, null)`.execute(as(CM))).rejects.toMatchObject({ code: 'BR422', message: expect.stringMatching(/^reversal_missing/) });
    const done = await as(CM).transaction().execute(async (trx) => {
      const rev = (await sql<Row>`insert into assistance_events (country_id, household_id, person_id, collected_by_person_id, program_id, type, method, amount_minor, currency, fund, funding_source, event_date, usd_per_unit, usd_amount_minor, reverses_event_id)
        select country_id, household_id, person_id, collected_by_person_id, program_id, type, method, -amount_minor, currency, fund, funding_source, event_date, usd_per_unit, -usd_amount_minor, id
        from assistance_events where id = ${e.id}::uuid returning id, created_by`.execute(trx)).rows[0]!;
      expect(rev.created_by).toBe(CM);
      await sql`select app.mark_event_reversed(${e.id}::uuid)`.execute(trx);
      await sql`select app.complete_reversal(${r.id}::uuid, ${rev.id}::uuid, null)`.execute(trx);
      return rev.id as string;
    });
    const [row] = await admin<Row>(db.url, `select status, reversal_event_id, reversal_journal_id from reversal_requests where id = $1`, [r.id]);
    expect(row).toEqual({ status: 'done', reversal_event_id: done, reversal_journal_id: null });
    await expect(request(CM, 'event', e.id)).rejects.toMatchObject({ code: 'BR422', message: expect.stringMatching(/^already_reversed/) });
    await expect(admin(db.url, `begin; select set_config('app.reversal_decision','on',true); update reversal_requests set status = 'open', reversal_event_id = null where id = '${r.id}'; commit;`)).rejects.toMatchObject({ code: '42501' });
  });

  it('RLS (forced) and the audit trigger are attached; another country sees nothing', async () => {
    const r = await admin<Row>(db.url, `select c.relrowsecurity, c.relforcerowsecurity,
        exists (select 1 from pg_trigger t where t.tgrelid = c.oid and t.tgname = 'audit_row') audited
      from pg_class c where c.relname = 'reversal_requests'`);
    expect(r).toEqual([{ relrowsecurity: true, relforcerowsecurity: true, audited: true }]);
    await request(CM, 'event', (await event()).id);
    expect((await sql`select 1 from reversal_requests`.execute(as(CM, [wb]))).rows).toEqual([]);
    await expect(sql`select 1 from reversal_requests`.execute(db.asRole('app_worker'))).rejects.toThrow(/permission denied/);
  });
});
