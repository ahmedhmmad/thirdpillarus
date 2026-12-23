import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { sql, type Kysely } from 'kysely';
import { startTestDb, type TestDb } from '@bms/test-db';

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

/** Runs one statement as the superuser (RLS bypassed, triggers apply), with app.user_id set when `user` is given. */
async function admin(url: string, text: string, params: unknown[] = [], user?: string): Promise<Row[]> {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try {
    if (user) await c.query(`select set_config('app.user_id', $1, false)`, [user]);
    return (await c.query(text, params)).rows;
  } finally {
    await c.end();
  }
}

/** 0104 and 0105: aid logged offline, held zakat waiting for its decisions, and the reversal of such an event. */
describe('held journals of offline handovers (0104, 0105)', () => {
  let db: TestDb;
  let gz: string, wb: string, hh: string, p: string, program: string, device: string;
  let dist: string, item: string, recipient: Row;
  let logger: string, cm: string, fin: string;
  const a = (text: string, params: unknown[] = [], user?: string) => admin(db.url, text, params, user);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const as = (user: string, countries = [gz]): Kysely<any> => db.asRole('app_api', countries, user);
  const user = async (name: string) => (await a(`insert into users (email, name_en) values ($1,$2) returning id`, [`${name}@example.org`, name]))[0]!.id as string;

  /** An event of a distribution (its own collection) unless `over` says it came from the web or a phone form. */
  const event = async (over: Row = {}, givenBy = logger): Promise<Row> => {
    const handover = (over.source ?? 'distribution') === 'distribution';
    const collection = crypto.randomUUID();
    if (handover) {
      await a(`insert into collection_events (id, country_id, distribution_id, recipient_id, household_id, station_id, method, mode, staff_user_id, device_time, late, collected_by_person_id, duplicate, override_reason)
        values ($1,$2,$3,$4,$5,$6,'manual','offline',$7,'2031-03-10T10:00:00Z',false,$8,true,'offline_conflict')`, [collection, gz, dist, recipient.id, hh, recipient.station_id, givenBy, p]);
    }
    const v: Row = {
      ...(handover ? { distribution_id: dist, collection_id: collection, distribution_item_id: item } : {}),
      country_id: gz, household_id: hh, person_id: p, collected_by_person_id: p, program_id: program, type: 'food_parcel', method: 'cash',
      amount_minor: 100, currency: 'USD', fund: 'zakat', funding_source: 'held_trust', event_date: '2031-03-10', usd_per_unit: '1', usd_amount_minor: 100,
      flag_needs_review: true, source: 'distribution', ...over,
    };
    const cols = Object.keys(v);
    return (await a(`insert into assistance_events (${cols.join(', ')}) values (${cols.map((_, i) => `$${i + 1}`).join(', ')}) returning *`, Object.values(v), logger))[0]!;
  };
  const hold = (e: string, country = gz) => sql`insert into field_held_journals (event_id, country_id) values (${e}::uuid, ${country}::uuid)`.execute(as(logger));
  const held = async () => { const e = await event(); await hold(e.id); return e.id as string; };
  const row = async (e: string) => (await a(`select * from field_held_journals where event_id = $1`, [e]))[0]!;
  const approve = (e: string, by = cm) => sql`update field_held_journals set state = 'approved', manager_id = ${by}::uuid, manager_reason = 'right' where event_id = ${e}::uuid`.execute(as(by));
  const reject = (e: string, by = cm) => sql`update field_held_journals set state = 'rejected', rejected_by = ${by}::uuid, reject_reason = 'wrong family' where event_id = ${e}::uuid`.execute(as(by));
  /** Posts the spend journal of `e` as Finance and marks the held row posted, in one transaction. */
  const post = (e: string, journalEvent = e, by = fin) => as(by).transaction().execute(async (trx) => {
    const account = async (kind: string, person: string | null) => (await sql<Row>`select app.ensure_account(${gz}::uuid, ${kind}, ${person}::uuid, 'USD') as id`.execute(trx)).rows[0]!.id as string;
    const from = await account('held', p), to = await account('zakat_paid_out', null);
    const j = (await sql<Row>`insert into ledger_journals (country_id, kind, person_id, event_id) values (${gz}::uuid, 'spend', ${p}::uuid, ${journalEvent}::uuid) returning id`.execute(trx)).rows[0]!.id as string;
    await sql`insert into ledger_entries (country_id, journal_id, account_id, currency, amount_minor) values (${gz}::uuid, ${j}::uuid, ${from}::uuid, 'USD', -100), (${gz}::uuid, ${j}::uuid, ${to}::uuid, 'USD', 100)`.execute(trx);
    await sql`update field_held_journals set state = 'posted', finance_id = ${by}::uuid, finance_reason = 'balance is enough', journal_id = ${j}::uuid where event_id = ${e}::uuid`.execute(trx);
    return j;
  });
  const request = async (e: string, by = logger) =>
    (await sql<Row>`insert into reversal_requests (country_id, target, event_id, reason) values (${gz}::uuid, 'event', ${e}::uuid, 'recorded by mistake') returning *`.execute(as(by))).rows[0]!;
  /** A Country Manager's approved reversal of `e`, as the API writes it. */
  const reverse = async (e: string, by = cm) => {
    const r = await request(e);
    await sql`select app.decide_reversal(${r.id}::uuid, 'manager', 'approve', null)`.execute(as(by));
    await as(by).transaction().execute(async (trx) => {
      const rev = (await sql<Row>`insert into assistance_events (country_id, household_id, person_id, collected_by_person_id, program_id, type, method, amount_minor, currency, fund, funding_source, event_date, eligibility_id, usd_per_unit, usd_amount_minor, reverses_event_id)
        select country_id, household_id, person_id, collected_by_person_id, program_id, type, method, -amount_minor, currency, fund, funding_source, event_date, eligibility_id, usd_per_unit, -usd_amount_minor, id
        from assistance_events where id = ${e}::uuid returning id`.execute(trx)).rows[0]!.id as string;
      await sql`select app.mark_event_reversed(${e}::uuid)`.execute(trx);
      await sql`select app.complete_reversal(${r.id}::uuid, ${rev}::uuid, null)`.execute(trx);
    });
  };

  beforeAll(async () => {
    db = await startTestDb();
    await db.migrate();
    const c = await a(`select id, code from countries where code in ('GZ','WB')`);
    gz = c.find((r) => r.code === 'GZ')!.id;
    wb = c.find((r) => r.code === 'WB')!.id;
    [logger, cm, fin] = [await user('logger'), await user('manager'), await user('finance')];
    hh = (await a(`insert into households (country_id, status, intake_source, preferred_language) values ($1,'active','staff','ar') returning id`, [gz]))[0]!.id;
    p = (await a(`insert into persons (country_id, household_id, role_in_household, name_en) values ($1,$2,'head','P') returning id`, [gz, hh]))[0]!.id;
    program = (await a(`insert into programs (code, name_ar, name_en) values ('HELD','h','Held') returning id`))[0]!.id;
    const loc = (await a(`insert into locations (country_id, name, address, map_url) values ($1,'Hall','S1','https://maps.google.com/?q=1') returning id`, [gz]))[0]!.id;
    dist = (await a(`insert into distributions (country_id, ref_code, program_id, title, date, location_id, fund_rule, currency)
      values ($1,'H-1',$2,'W','2031-03-10',$3,'zakat_and_sadaqah','USD') returning id`, [gz, program, loc]))[0]!.id;
    item = (await a(`insert into distribution_items (distribution_id, kind, amount_minor) values ($1,'cash',100) returning id`, [dist]))[0]!.id;
    recipient = (await a(`insert into distribution_recipients (country_id, distribution_id, household_id) values ($1,$2,$3) returning *`, [gz, dist, hh]))[0]!;
    device = '00000000-0000-4000-8000-0000000000d1';
    await a(`insert into devices (id, user_id, platform, model, os_version, app_version) values ($1,$2,'android','m','14','1.0.0')`, [device, logger]);
    // money to spend: a receipt of 1000.00 USD held for the person
    await as(fin).transaction().execute(async (trx) => {
      const h = (await sql<Row>`select app.ensure_account(${gz}::uuid, 'held', ${p}::uuid, 'USD') as id`.execute(trx)).rows[0]!.id;
      const z = (await sql<Row>`select app.ensure_account(${gz}::uuid, 'zakat_received', null, 'USD') as id`.execute(trx)).rows[0]!.id;
      const j = (await sql<Row>`insert into ledger_journals (country_id, kind, person_id, donor_ref) values (${gz}::uuid, 'receipt', ${p}::uuid, 'D-1') returning id`.execute(trx)).rows[0]!.id;
      await sql`insert into ledger_entries (country_id, journal_id, account_id, currency, amount_minor) values (${gz}::uuid, ${j}::uuid, ${h}::uuid, 'USD', 100000), (${gz}::uuid, ${j}::uuid, ${z}::uuid, 'USD', -100000)`.execute(trx);
    });
  }, 120_000);
  afterAll(() => db?.stop());

  it('an event logged offline keeps its phone, its digest and the phone time together, and why it needs review', async () => {
    const e = await event({ funding_source: 'pool', fund: 'sadaqah', source: 'device', flag_needs_review: true, field_device_id: device, field_digest: 'd'.repeat(64), field_device_time: '2031-03-10T10:00:00Z', review_reasons: ['not_enrolled'] });
    expect(e.review_reasons).toEqual(['not_enrolled']);
    expect((await event()).review_reasons).toEqual([]);
    await expect(event({ field_device_id: device })).rejects.toMatchObject({ code: '23514' });
    await expect(event({ field_device_time: '2031-03-10T10:00:00Z' })).rejects.toMatchObject({ code: '23514' });
    await expect(a(`update assistance_events set review_reasons = '{}' where id = $1`, [e.id])).rejects.toMatchObject({ code: '42501' });
  });

  it('recorded zakat still needs an eligibility or a review; only a reversed event and its reversal row do without', async () => {
    await expect(event({ flag_needs_review: false })).rejects.toMatchObject({ code: '23514' });
    const e = await event({ funding_source: 'pool' });
    await expect(sql`select app.resolve_event_flag(${e.id}::uuid, 'needs_review', 'looked at it')`.execute(as(cm))).rejects.toMatchObject({ code: '23514' });
    await reverse(e.id);
    const [now] = await a(`select status, flag_needs_review from assistance_events where id = $1`, [e.id]);
    expect(now).toEqual({ status: 'reversed', flag_needs_review: false });
  });

  it('goes held, approved, posted; the signatures of the two sides stay and the journal must pay for the event', async () => {
    const e = await held();
    expect(await row(e)).toMatchObject({ state: 'held', manager_id: null, finance_id: null, journal_id: null });
    await expect(post(e)).rejects.toMatchObject({ code: 'BR409', message: expect.stringMatching(/from held to posted/) });
    await approve(e);
    await expect(sql`update field_held_journals set manager_reason = 'another reason' where event_id = ${e}::uuid`.execute(as(cm))).rejects.toMatchObject({ code: '42501' });
    await expect(post(e, await held())).rejects.toMatchObject({ code: '23514' });
    await expect(post(e, e, cm)).rejects.toMatchObject({ code: '23514' }); // the approver cannot post
    const j = await post(e);
    expect(await row(e)).toMatchObject({ state: 'posted', manager_id: cm, finance_id: fin, journal_id: j });
    await expect(reject(e)).rejects.toMatchObject({ code: 'BR409' });
  });

  it('is rejected from held or approved, and a rejected one never comes back; it may only gain its sadaqah event', async () => {
    const e = await held();
    await reject(e);
    expect(await row(e)).toMatchObject({ state: 'rejected', manager_id: null, rejected_by: cm, reject_reason: 'wrong family' });
    await expect(approve(e)).rejects.toMatchObject({ code: 'BR409' });
    await expect(sql`update field_held_journals set state = 'approved', manager_id = ${cm}::uuid, manager_reason = 'x', rejected_by = null, reject_reason = null where event_id = ${e}::uuid`.execute(as(cm))).rejects.toMatchObject({ code: '42501' });
    const s = await event({ fund: 'sadaqah', funding_source: 'pool', flag_needs_review: false, source: 'web' });
    const link = (id: string) => sql`update field_held_journals set sadaqah_event_id = ${id}::uuid where event_id = ${e}::uuid`.execute(as(cm));
    await link(s.id);
    await expect(link((await event({ fund: 'sadaqah', funding_source: 'pool', flag_needs_review: false, source: 'web' })).id)).rejects.toMatchObject({ code: '42501' });
    const f = await held();
    await approve(f);
    await reject(f, fin);
    expect(await row(f)).toMatchObject({ state: 'rejected', manager_id: cm, rejected_by: fin });
    const g = await held();
    await expect(sql`update field_held_journals set sadaqah_event_id = ${s.id}::uuid where event_id = ${g}::uuid`.execute(as(cm))).rejects.toMatchObject({ code: 'BR409' });
  });

  it('app_api cannot start a held journal decided, for an event that does not wait in review, or delete one; nobody can', async () => {
    const e = await event();
    await expect(sql`insert into field_held_journals (event_id, country_id, state, manager_id, manager_reason) values (${e.id}::uuid, ${gz}::uuid, 'approved', ${cm}::uuid, 'x')`.execute(as(cm))).rejects.toMatchObject({ code: '23514' });
    await expect(hold((await event({ funding_source: 'pool' })).id)).rejects.toMatchObject({ code: '42501' });
    const waiting = await held();
    await expect(sql`delete from field_held_journals where event_id = ${waiting}::uuid`.execute(as(cm))).rejects.toThrow(/permission denied/);
    await expect(sql`update field_held_journals set event_id = ${e.id}::uuid where event_id = ${waiting}::uuid`.execute(as(cm))).rejects.toThrow(/permission denied/);
    await expect(a(`delete from field_held_journals where event_id = $1`, [waiting])).rejects.toMatchObject({ code: '42501' });
    await expect(a(`truncate field_held_journals`)).rejects.toMatchObject({ code: '42501' });
  });

  it('a reversal needs Finance only when the event has a journal, and an open request stops the post', async () => {
    const e = await held();
    await approve(e);
    expect(await request(e)).toMatchObject({ needs_manager: true, needs_finance: false });
    await expect(post(e)).rejects.toMatchObject({ code: 'BR409', message: expect.stringMatching(/open reversal request/) });
    expect(await a(`select 1 from ledger_journals where event_id = $1`, [e])).toEqual([]);
    const f = await held();
    await approve(f);
    await post(f);
    expect(await request(f)).toMatchObject({ needs_manager: true, needs_finance: true });
  });

  it('who gave the aid cannot decide its reversal, also when the hub phone of another person sent it', async () => {
    const giver = await user('giver');
    const e = await event({}, giver);
    expect(e.created_by).toBe(logger);
    const r = await request(e.id);
    const decide = (by: string) => sql`select app.decide_reversal(${r.id}::uuid, 'manager', 'approve', null)`.execute(as(by));
    for (const by of [giver, logger]) await expect(decide(by)).rejects.toMatchObject({ code: 'BR403', message: expect.stringMatching(/^own_entry/) });
    await decide(cm);
  });

  it('a post and a reversal request at the same moment: the request sees the journal, or the post is refused', async () => {
    const e = await held();
    await approve(e);
    const [posted, asked] = await Promise.allSettled([post(e), request(e)]);
    expect(asked.status).toBe('fulfilled');
    const needsFinance = (asked as PromiseFulfilledResult<Row>).value.needs_finance as boolean;
    expect(needsFinance).toBe(posted.status === 'fulfilled');
  });

  it('reversing the event ends the wait, and clears its flags with the reason', async () => {
    const e = await event({ flag_duplicate: true, duplicate_reason: 'offline_conflict' });
    await hold(e.id);
    await reverse(e.id);
    expect(await row(e.id)).toMatchObject({ state: 'rejected', rejected_by: cm, reject_reason: 'recorded by mistake' });
    const [now] = await a(`select status, flag_needs_review, flag_duplicate from assistance_events where id = $1`, [e.id]);
    expect(now).toEqual({ status: 'reversed', flag_needs_review: false, flag_duplicate: false });
    const why = await a(`select flag, reason, resolved_by from event_resolutions where event_id = $1 order by flag`, [e.id]);
    expect(why).toEqual([{ flag: 'duplicate', reason: 'recorded by mistake', resolved_by: cm }, { flag: 'needs_review', reason: 'recorded by mistake', resolved_by: cm }]);
    await expect(approve(e.id)).rejects.toMatchObject({ code: 'BR409' });
  });

  it('RLS (forced) and the audit trigger are attached; another country sees nothing; each decision is audited by row id', async () => {
    expect(await a(`select c.relrowsecurity, c.relforcerowsecurity, exists (select 1 from pg_trigger t where t.tgrelid = c.oid and t.tgname = 'audit_row') audited
      from pg_class c where c.relname = 'field_held_journals'`)).toEqual([{ relrowsecurity: true, relforcerowsecurity: true, audited: true }]);
    const e = await held();
    await approve(e);
    expect((await sql`select 1 from field_held_journals`.execute(as(cm, [wb]))).rows).toEqual([]);
    await expect(hold((await event()).id, wb)).rejects.toMatchObject({ code: '42501' });
    await expect(sql`select 1 from field_held_journals`.execute(db.asRole('app_worker'))).rejects.toThrow(/permission denied/);
    const log = await a(`select action, after->>'state' as state from audit_log where table_name = 'field_held_journals' and row_id::text = $1 order by id`, [(await row(e)).id]);
    expect(log).toEqual([{ action: 'INSERT', state: 'held' }, { action: 'UPDATE', state: 'approved' }]);
  });
});
