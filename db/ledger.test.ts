import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { sql, type Kysely } from 'kysely';
import { startTestDb, type TestDb } from '@bms/test-db';

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
type Line = { account: string; currency: string; amount: number };

async function admin<T extends pg.QueryResultRow>(url: string, text: string, params: unknown[] = []): Promise<T[]> {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try {
    return (await c.query<T>(text, params)).rows;
  } finally {
    await c.end();
  }
}

describe('held-zakat ledger schema', () => {
  let db: TestDb;
  let gz: string, wb: string, hhGz: string;
  let api: Kysely<any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  const U = '00000000-0000-0000-0000-000000000001';

  const newPerson = async (country = gz): Promise<string> => {
    const hh = country === gz ? hhGz : (await admin<Row>(db.url, `insert into households (country_id, status, intake_source, preferred_language) values ($1,'active','staff','ar') returning id`, [country]))[0]!.id;
    return (await admin<Row>(db.url, `insert into persons (country_id, household_id, role_in_household, name_en) values ($1,$2,'child','P') returning id`, [country, hh]))[0]!.id;
  };

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const ensure = async (k: Kysely<any>, kind: string, person: string | null, currency: string, country = gz): Promise<string> =>
    (await sql<Row>`select app.ensure_account(${country}::uuid, ${kind}, ${person}::uuid, ${currency}) as id`.execute(k)).rows[0]!.id;

  /** Posts one journal and its lines as app_api in one transaction. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const post = (person: string, lines: Line[], extra: Record<string, unknown> = { kind: 'receipt', donor_ref: 'D-2214' }, k: Kysely<any> = api) =>
    k.transaction().execute(async (trx) => {
      const cols = { country_id: gz, person_id: person, ...extra };
      const names = Object.keys(cols);
      const j = (await sql<Row>`insert into ledger_journals (${sql.raw(names.join(', '))}) values (${sql.join(Object.values(cols))}) returning id`.execute(trx)).rows[0]!.id as string;
      for (const l of lines) {
        await sql`insert into ledger_entries (country_id, journal_id, account_id, currency, amount_minor) values (${gz}::uuid, ${j}::uuid, ${l.account}::uuid, ${l.currency}, ${l.amount})`.execute(trx);
      }
      return j;
    });

  const balance = async (account: string) =>
    (await admin<Row>(db.url, `select balance_minor::int b from ledger_accounts where id = $1`, [account]))[0]!.b as number;

  /** A person with a held ILS account funded to `amount`. */
  const funded = async (amount = 1000) => {
    const p = await newPerson();
    const held = await ensure(api, 'held', p, 'ILS');
    const zr = await ensure(api, 'zakat_received', null, 'ILS');
    await post(p, [{ account: held, currency: 'ILS', amount }, { account: zr, currency: 'ILS', amount: -amount }]);
    return { p, held, zr };
  };

  beforeAll(async () => {
    db = await startTestDb();
    await db.migrate();
    const c = await admin<Row>(db.url, `select id, code from countries where code in ('GZ','WB')`);
    gz = c.find((r) => r.code === 'GZ')!.id;
    wb = c.find((r) => r.code === 'WB')!.id;
    hhGz = (await admin<Row>(db.url, `insert into households (country_id, status, intake_source, preferred_language) values ($1,'active','staff','ar') returning id`, [gz]))[0]!.id;
    api = db.asRole('app_api', [gz], U);
  });
  afterAll(() => db?.stop());

  it('a balanced receipt commits and sets the held balance', async () => {
    const { held, zr } = await funded(1000);
    expect(await balance(held)).toBe(1000);
    // Organization accounts carry no cached balance.
    expect((await admin<Row>(db.url, `select balance_minor, person_id from ledger_accounts where id = $1`, [zr]))[0]).toEqual({ balance_minor: null, person_id: null });
    const [j] = await admin<Row>(db.url, `select created_by from ledger_journals j where exists (select 1 from ledger_entries e where e.journal_id = j.id and e.account_id = $1)`, [held]);
    expect(j!.created_by).toBe(U);
  });

  it('refuses an unbalanced journal at commit', async () => {
    const p = await newPerson();
    const held = await ensure(api, 'held', p, 'ILS');
    const zr = await ensure(api, 'zakat_received', null, 'ILS');
    await expect(post(p, [{ account: held, currency: 'ILS', amount: 1000 }, { account: zr, currency: 'ILS', amount: -999 }]))
      .rejects.toMatchObject({ code: '23514', message: expect.stringMatching(/^journal_unbalanced/) });
    expect(await balance(held)).toBe(0);
  });

  it('balances each currency separately', async () => {
    const p = await newPerson();
    const heldIls = await ensure(api, 'held', p, 'ILS');
    const heldUsd = await ensure(api, 'held', p, 'USD');
    const fxIls = await ensure(api, 'fx', null, 'ILS');
    const fxUsd = await ensure(api, 'fx', null, 'USD');
    const conv = { kind: 'conversion' };
    await expect(post(p, [
      { account: heldIls, currency: 'ILS', amount: 1000 }, { account: fxIls, currency: 'ILS', amount: -1000 },
      { account: heldUsd, currency: 'USD', amount: 270 }, { account: fxUsd, currency: 'USD', amount: -200 },
    ], conv)).rejects.toMatchObject({ code: '23514', message: expect.stringMatching(/^journal_unbalanced/) });
    // Sums that cancel across currencies are still unbalanced per currency.
    await expect(post(p, [
      { account: heldIls, currency: 'ILS', amount: 100 }, { account: heldUsd, currency: 'USD', amount: -100 },
    ], conv)).rejects.toMatchObject({ code: '23514' });
    await post(p, [
      { account: heldIls, currency: 'ILS', amount: 1000 }, { account: fxIls, currency: 'ILS', amount: -1000 },
      { account: heldUsd, currency: 'USD', amount: 270 }, { account: fxUsd, currency: 'USD', amount: -270 },
    ], conv);
    expect([await balance(heldIls), await balance(heldUsd)]).toEqual([1000, 270]);
  });

  it('refuses a one-line journal and a journal with no lines', async () => {
    const p = await newPerson();
    const held = await ensure(api, 'held', p, 'ILS');
    await expect(post(p, [{ account: held, currency: 'ILS', amount: 1000 }])).rejects.toMatchObject({ code: '23514', message: expect.stringMatching(/^journal_unbalanced/) });
    await expect(post(p, [])).rejects.toMatchObject({ code: '23514', message: expect.stringMatching(/^journal_unbalanced/) });
    expect((await admin<Row>(db.url, `select count(*)::int n from ledger_journals where person_id = $1`, [p]))[0]!.n).toBe(0);
  });

  it('a spend above the held balance fails on the balance check and leaves the balance', async () => {
    const { p, held } = await funded(1000);
    const paid = await ensure(api, 'zakat_paid_out', null, 'ILS');
    await expect(post(p, [{ account: held, currency: 'ILS', amount: -1001 }, { account: paid, currency: 'ILS', amount: 1001 }], { kind: 'spend' }))
      .rejects.toMatchObject({ code: '23514', constraint: 'ledger_accounts_balance_nonneg' });
    expect(await balance(held)).toBe(1000);
    await post(p, [{ account: held, currency: 'ILS', amount: -1000 }, { account: paid, currency: 'ILS', amount: 1000 }], { kind: 'spend' });
    expect(await balance(held)).toBe(0);
  });

  it('refuses an entry whose currency differs from its account', async () => {
    const p = await newPerson();
    const heldUsd = await ensure(api, 'held', p, 'USD');
    const zr = await ensure(api, 'zakat_received', null, 'ILS');
    await expect(post(p, [{ account: heldUsd, currency: 'ILS', amount: 1000 }, { account: zr, currency: 'ILS', amount: -1000 }]))
      .rejects.toMatchObject({ code: '23514', message: expect.stringMatching(/^currency_mismatch/) });
  });

  it('refuses a line on another person\'s account', async () => {
    const { held } = await funded(1000);
    const other = await newPerson();
    const paid = await ensure(api, 'zakat_paid_out', null, 'ILS');
    await expect(post(other, [{ account: held, currency: 'ILS', amount: -500 }, { account: paid, currency: 'ILS', amount: 500 }], { kind: 'spend' }))
      .rejects.toMatchObject({ code: '23514', message: expect.stringMatching(/^account_person_mismatch/) });
    expect(await balance(held)).toBe(1000);
  });

  it('refuses lines added to a journal from an earlier transaction', async () => {
    const { held, zr } = await funded(1000);
    const [j] = await admin<Row>(db.url, `select journal_id from ledger_entries where account_id = $1`, [held]);
    await expect(api.transaction().execute(async (trx) => {
      await sql`insert into ledger_entries (country_id, journal_id, account_id, currency, amount_minor) values (${gz}::uuid, ${j!.journal_id}::uuid, ${held}::uuid, 'ILS', 5)`.execute(trx);
      await sql`insert into ledger_entries (country_id, journal_id, account_id, currency, amount_minor) values (${gz}::uuid, ${j!.journal_id}::uuid, ${zr}::uuid, 'ILS', -5)`.execute(trx);
    })).rejects.toMatchObject({ code: '42501', message: expect.stringMatching(/^journal_closed/) });
    expect(await balance(held)).toBe(1000);
  });

  it('enforces the journal and account row checks', async () => {
    const p = await newPerson();
    const held = await ensure(api, 'held', p, 'ILS');
    const zr = await ensure(api, 'zakat_received', null, 'ILS');
    const lines = [{ account: held, currency: 'ILS', amount: 10 }, { account: zr, currency: 'ILS', amount: -10 }];
    await expect(post(p, lines, { kind: 'receipt' })).rejects.toThrow(/check constraint/); // donor_ref
    await expect(post(p, lines, { kind: 'receipt', donor_ref: 'Ahmed Ali' })).rejects.toThrow(/check constraint/); // a code, never a name
    await expect(post(p, lines, { kind: 'opening_balance' })).rejects.toThrow(/check constraint/); // source_ref
    await expect(post(p, lines, { kind: 'reversal' })).rejects.toThrow(/check constraint/); // reverses_journal_id
    await expect(post(p, lines, { kind: 'bogus' })).rejects.toThrow(/check constraint/);
    await expect(post(p, lines, { kind: 'receipt', donor_ref: 'D-1', scope: 'bogus' })).rejects.toThrow(/check constraint/);
    await expect(post(p, [{ account: held, currency: 'ILS', amount: 0 }, { account: zr, currency: 'ILS', amount: 0 }])).rejects.toThrow(/check constraint/);
    await post(p, lines, { kind: 'opening_balance', source_ref: 'sheet-2026 row 4' });
    // Person kinds need a person; organization kinds take none.
    await expect(ensure(api, 'held', null, 'ILS')).rejects.toThrow(/check constraint/);
    await expect(ensure(api, 'fx', p, 'ILS')).rejects.toThrow(/check constraint/);
    await expect(ensure(api, 'savings', p, 'ILS')).rejects.toThrow(/check constraint/);
    await expect(admin(db.url, `insert into ledger_accounts (country_id, kind, person_id, currency) values ($1,'payout_due',$2,'ILS')`, [gz, p])).rejects.toThrow(/check constraint/); // no balance
  });

  it('a reversal points at one journal, at most once', async () => {
    const p = await newPerson();
    const held = await ensure(api, 'held', p, 'ILS');
    const zr = await ensure(api, 'zakat_received', null, 'ILS');
    const j = await post(p, [{ account: held, currency: 'ILS', amount: 300 }, { account: zr, currency: 'ILS', amount: -300 }]);
    const back = [{ account: held, currency: 'ILS', amount: -300 }, { account: zr, currency: 'ILS', amount: 300 }];
    await expect(post(p, back, { kind: 'spend', reverses_journal_id: j })).rejects.toThrow(/check constraint/);
    // 0032: a reversal journal needs a fully approved request, here by a Finance user who did not post the journal
    const r = await sql<Row>`insert into reversal_requests (country_id, target, journal_id, reason, needs_manager, needs_finance)
      values (${gz}::uuid, 'journal', ${j}::uuid, 'reversal for the test', false, false) returning id`.execute(api);
    await sql`select app.decide_reversal(${r.rows[0]!.id}::uuid, 'finance', 'approve', null)`.execute(db.asRole('app_api', [gz], '00000000-0000-0000-0000-000000000002'));
    await post(p, back, { kind: 'reversal', reverses_journal_id: j });
    await expect(post(p, back, { kind: 'reversal', reverses_journal_id: j })).rejects.toThrow(/duplicate key/);
    expect(await balance(held)).toBe(0);
  });

  it('ensure_account inserts once and returns the same id; out-of-scope countries are refused', async () => {
    const p = await newPerson();
    const a = await ensure(api, 'payout_due', p, 'ILS');
    expect(await ensure(api, 'payout_due', p, 'ILS')).toBe(a);
    const fx1 = await ensure(api, 'fx', null, 'EGP');
    expect(await ensure(api, 'fx', null, 'EGP')).toBe(fx1);
    expect((await admin<Row>(db.url, `select count(*)::int n from ledger_accounts where country_id = $1 and kind = 'fx' and currency = 'EGP'`, [gz]))[0]!.n).toBe(1);
    expect((await admin<Row>(db.url, `select balance_minor::int b, closed_at from ledger_accounts where id = $1`, [a]))[0]).toEqual({ b: 0, closed_at: null });
    await expect(ensure(api, 'fx', null, 'EGP', wb)).rejects.toMatchObject({ code: '42501' });
    await expect(ensure(db.asRole('app_api', [], U), 'fx', null, 'EGP')).rejects.toMatchObject({ code: '42501' });
    const pWb = await newPerson(wb);
    await expect(ensure(db.asRole('app_api', [gz, wb], U), 'held', pWb, 'ILS', gz)).rejects.toThrow(/foreign key/); // person of another country
    await expect(ensure(db.asRole('app_worker'), 'fx', null, 'EGP')).rejects.toThrow(/permission denied for function/);
  });

  it('app_api cannot update balances or change journals and entries', async () => {
    const { held } = await funded(1000);
    await expect(sql`update ledger_accounts set balance_minor = 5000 where id = ${held}::uuid`.execute(api)).rejects.toThrow(/permission denied/);
    await expect(sql`update ledger_accounts set closed_at = now() where id = ${held}::uuid`.execute(api)).rejects.toThrow(/permission denied/);
    await expect(sql`insert into ledger_accounts (country_id, kind, currency) values (${gz}::uuid, 'fx', 'JOD')`.execute(api)).rejects.toThrow(/permission denied/);
    await expect(sql`delete from ledger_accounts where id = ${held}::uuid`.execute(api)).rejects.toThrow(/permission denied/);
    await expect(sql`update ledger_entries set amount_minor = 1`.execute(api)).rejects.toThrow(/permission denied/);
    await expect(sql`delete from ledger_entries`.execute(api)).rejects.toThrow(/permission denied/);
    await expect(sql`update ledger_journals set memo = 'x'`.execute(api)).rejects.toThrow(/permission denied/);
    await expect(sql`delete from ledger_journals`.execute(api)).rejects.toThrow(/permission denied/);
    await expect(sql`truncate ledger_entries`.execute(api)).rejects.toThrow(/permission denied/);
    await expect(sql`select 1 from ledger_entries`.execute(db.asRole('app_worker'))).rejects.toThrow(/permission denied/);
    expect(await balance(held)).toBe(1000);
  });

  it('refuses direct changes even for the owner', async () => {
    const { held } = await funded(1000);
    await expect(admin(db.url, `update ledger_accounts set balance_minor = 5000 where id = $1`, [held])).rejects.toMatchObject({ code: '42501' });
    await expect(admin(db.url, `update ledger_accounts set currency = 'USD' where id = $1`, [held])).rejects.toMatchObject({ code: '42501' });
    await expect(admin(db.url, `update ledger_accounts set closed_at = now() where id = $1`, [held])).rejects.toMatchObject({ code: '42501' });
    await expect(admin(db.url, `delete from ledger_accounts where id = $1`, [held])).rejects.toMatchObject({ code: '42501' });
    await expect(admin(db.url, `update ledger_entries set amount_minor = 1 where account_id = $1`, [held])).rejects.toMatchObject({ code: '42501' });
    await expect(admin(db.url, `delete from ledger_entries where account_id = $1`, [held])).rejects.toMatchObject({ code: '42501' });
    await expect(admin(db.url, `update ledger_journals set memo = 'x'`)).rejects.toMatchObject({ code: '42501' });
    await expect(admin(db.url, `truncate ledger_entries, ledger_journals, ledger_accounts cascade`)).rejects.toMatchObject({ code: '42501' });
    expect(await balance(held)).toBe(1000);
  });

  it('close_held_accounts refuses a non-zero balance, closes once, and a later posting fails with account_closed', async () => {
    const { p, held, zr } = await funded(1000);
    await expect(sql`select app.close_held_accounts(${p}::uuid)`.execute(api)).rejects.toMatchObject({ message: expect.stringMatching(/^held_balance/) });
    expect((await admin<Row>(db.url, `select closed_at from ledger_accounts where id = $1`, [held]))[0]!.closed_at).toBeNull();
    const due = await ensure(api, 'payout_due', p, 'ILS');
    const paid = await ensure(api, 'zakat_paid_out', null, 'ILS');
    // Payout and close in one transaction, as Task 7 does.
    await api.transaction().execute(async (trx) => {
      const j = (await sql<Row>`insert into ledger_journals (country_id, person_id, kind) values (${gz}::uuid, ${p}::uuid, 'payout') returning id`.execute(trx)).rows[0]!.id;
      await sql`insert into ledger_entries (country_id, journal_id, account_id, currency, amount_minor) values (${gz}::uuid, ${j}::uuid, ${held}::uuid, 'ILS', -1000), (${gz}::uuid, ${j}::uuid, ${paid}::uuid, 'ILS', 1000)`.execute(trx);
      await sql`select app.close_held_accounts(${p}::uuid)`.execute(trx);
    });
    const [closed] = await admin<Row>(db.url, `select closed_at from ledger_accounts where id = $1`, [held]);
    expect(closed!.closed_at).not.toBeNull();
    await sql`select app.close_held_accounts(${p}::uuid)`.execute(api); // already closed: unchanged
    expect((await admin<Row>(db.url, `select closed_at from ledger_accounts where id = $1`, [held]))[0]!.closed_at).toEqual(closed!.closed_at);
    // Credit or debit, a closed held account takes no posting.
    await expect(post(p, [{ account: held, currency: 'ILS', amount: 50 }, { account: zr, currency: 'ILS', amount: -50 }]))
      .rejects.toMatchObject({ message: expect.stringMatching(/^account_closed/) });
    // payout_due stays open.
    await post(p, [{ account: due, currency: 'ILS', amount: 50 }, { account: zr, currency: 'ILS', amount: -50 }], { kind: 'opening_balance', source_ref: 'r' });
    expect(await balance(due)).toBe(50);
    expect(await balance(held)).toBe(0);
    // Not callable outside the person's country or by the worker.
    await expect(sql`select app.close_held_accounts(${p}::uuid)`.execute(db.asRole('app_api', [wb], U))).rejects.toMatchObject({ code: '42501' });
    await expect(sql`select app.close_held_accounts(${p}::uuid)`.execute(db.asRole('app_worker'))).rejects.toThrow(/permission denied for function/);
  });

  it('a GZ session cannot see or post to WB ledger rows', async () => {
    const pWb = await newPerson(wb);
    const wbApi = db.asRole('app_api', [wb], U);
    const held = await ensure(wbApi, 'held', pWb, 'ILS', wb);
    expect((await sql`select id from ledger_accounts where id = ${held}::uuid`.execute(api)).rows).toEqual([]);
    expect((await sql`select id from ledger_accounts where id = ${held}::uuid`.execute(wbApi)).rows).toHaveLength(1);
    await expect(sql`insert into ledger_journals (country_id, person_id, kind, donor_ref) values (${wb}::uuid, ${pWb}::uuid, 'receipt', 'D-1')`.execute(api)).rejects.toThrow(/row-level security/);
  });

  it('records every ledger row in the audit log', async () => {
    await funded(700);
    const n = await admin<Row>(db.url, `select table_name, count(*)::int n from audit_log where table_name in ('ledger_accounts','ledger_journals','ledger_entries') group by 1 order by 1`);
    expect(n.map((r) => r.table_name)).toEqual(['ledger_accounts', 'ledger_entries', 'ledger_journals']);
  });

  it('lock_ledger_accounts row-locks accounts for app_api: a concurrent posting waits for the commit', async () => {
    const { p, held, zr } = await funded(1000);
    const due = await ensure(api, 'payout_due', p, 'ILS');
    // A plain locking SELECT needs UPDATE privilege, which app_api does not hold.
    await expect(sql`select 1 from ledger_accounts where id = ${held}::uuid for no key update`.execute(api)).rejects.toThrow(/permission denied/);
    const other = db.asRole('app_api', [gz], U);
    await sql`set lock_timeout = '300ms'`.execute(other);
    await api.transaction().execute(async (trx) => {
      await sql`select app.lock_ledger_accounts(${[held, due]}::uuid[])`.execute(trx);
      await expect(post(p, [{ account: held, currency: 'ILS', amount: 5 }, { account: zr, currency: 'ILS', amount: -5 }], undefined, other))
        .rejects.toMatchObject({ code: '55P03' }); // lock_not_available: it waited on the lock
    });
    await post(p, [{ account: held, currency: 'ILS', amount: 5 }, { account: zr, currency: 'ILS', amount: -5 }], undefined, other);
    expect(await balance(held)).toBe(1005);
  });

  it('lock_ledger_accounts refuses accounts outside the session countries', async () => {
    const pWb = await newPerson(wb);
    const heldWb = await ensure(db.asRole('app_api', [wb], U), 'held', pWb, 'ILS', wb);
    const { held } = await funded(10);
    await expect(sql`select app.lock_ledger_accounts(${[held, heldWb]}::uuid[])`.execute(api)).rejects.toMatchObject({ code: '42501' });
    await expect(sql`select app.lock_ledger_accounts(${[held]}::uuid[])`.execute(db.asRole('app_api', [], U))).rejects.toMatchObject({ code: '42501' });
    await expect(sql`select app.lock_ledger_accounts(${[held]}::uuid[])`.execute(db.asRole('app_worker'))).rejects.toThrow(/permission denied for function/);
    await sql`select app.lock_ledger_accounts(${[held]}::uuid[])`.execute(api);
  });

  it('journal created_by is always the session user and never null', async () => {
    const p = await newPerson();
    const held = await ensure(api, 'held', p, 'ILS');
    const zr = await ensure(api, 'zakat_received', null, 'ILS');
    const lines = [{ account: held, currency: 'ILS', amount: 10 }, { account: zr, currency: 'ILS', amount: -10 }];
    const forged = '00000000-0000-0000-0000-000000000099';
    const j = await post(p, lines, { kind: 'receipt', donor_ref: 'D-7', created_by: forged });
    expect((await admin<Row>(db.url, `select created_by from ledger_journals where id = $1`, [j]))[0]!.created_by).toBe(U);
    await expect(post(p, lines, { kind: 'receipt', donor_ref: 'D-7' }, db.asRole('app_api', [gz], ''))).rejects.toMatchObject({ code: '42501' });
  });
});
