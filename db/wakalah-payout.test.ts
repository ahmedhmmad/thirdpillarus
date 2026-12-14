import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { sql, type Kysely } from 'kysely';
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

/** 0033: app.reopen_held_accounts (ruling R21), the only way back from a closed held account. */
describe('reopening held accounts (0033)', () => {
  let db: TestDb;
  let gz: string, wb: string, hh: string;
  let api: Kysely<any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  const U = '00000000-0000-0000-0000-000000000001';

  const ensure = async (kind: string, person: string | null): Promise<string> =>
    (await sql<Row>`select app.ensure_account(${gz}::uuid, ${kind}, ${person}::uuid, 'ILS') as id`.execute(api)).rows[0]!.id;
  /** One journal of two ILS lines, as app_api, optionally closing the person's held accounts in the same transaction. */
  const post = (person: string, kind: string, a: string, b: string, amount: number, close = false) =>
    api.transaction().execute(async (trx) => {
      const extra = kind === 'receipt' ? sql`, donor_ref` : sql``;
      const extraV = kind === 'receipt' ? sql`, 'D-1'` : sql``;
      const j = (await sql<Row>`insert into ledger_journals (country_id, person_id, kind${extra}) values (${gz}::uuid, ${person}::uuid, ${kind}${extraV}) returning id`.execute(trx)).rows[0]!.id;
      await sql`insert into ledger_entries (country_id, journal_id, account_id, currency, amount_minor)
                values (${gz}::uuid, ${j}::uuid, ${a}::uuid, 'ILS', ${amount}), (${gz}::uuid, ${j}::uuid, ${b}::uuid, 'ILS', ${-amount})`.execute(trx);
      if (close) await sql`select app.close_held_accounts(${person}::uuid)`.execute(trx);
    });
  const closedAt = async (account: string) => (await admin<Row>(db.url, `select closed_at from ledger_accounts where id = $1`, [account]))[0]!.closed_at;

  beforeAll(async () => {
    db = await startTestDb();
    await db.migrate();
    const c = await admin<Row>(db.url, `select id, code from countries where code in ('GZ','WB')`);
    gz = c.find((r) => r.code === 'GZ')!.id;
    wb = c.find((r) => r.code === 'WB')!.id;
    hh = (await admin<Row>(db.url, `insert into households (country_id, status, intake_source, preferred_language) values ($1,'active','staff','ar') returning id`, [gz]))[0]!.id;
    api = db.asRole('app_api', [gz], U);
  });
  afterAll(() => db?.stop());

  it('a paid-out, closed held account reopens and takes a receipt again', async () => {
    const p = (await admin<Row>(db.url, `insert into persons (country_id, household_id, role_in_household, name_en) values ($1,$2,'child','P') returning id`, [gz, hh]))[0]!.id;
    const held = await ensure('held', p);
    const received = await ensure('zakat_received', null);
    const paid = await ensure('zakat_paid_out', null);
    await post(p, 'receipt', held, received, 500);
    await post(p, 'payout', paid, held, 500, true);
    expect(await closedAt(held)).not.toBeNull();
    await expect(post(p, 'receipt', held, received, 10)).rejects.toMatchObject({ message: expect.stringMatching(/^account_closed/) });

    // Not callable outside the person's country or by the worker; nobody clears closed_at directly.
    await expect(sql`select app.reopen_held_accounts(${p}::uuid)`.execute(db.asRole('app_api', [wb], U))).rejects.toMatchObject({ code: '42501' });
    await expect(sql`select app.reopen_held_accounts(${p}::uuid)`.execute(db.asRole('app_worker'))).rejects.toThrow(/permission denied for function/);
    await expect(admin(db.url, `update ledger_accounts set closed_at = null where id = $1`, [held])).rejects.toMatchObject({ code: '42501' });
    expect(await closedAt(held)).not.toBeNull();

    await sql`select app.reopen_held_accounts(${p}::uuid)`.execute(api);
    expect(await closedAt(held)).toBeNull();
    await post(p, 'receipt', held, received, 10);
    expect((await admin<Row>(db.url, `select balance_minor::int b from ledger_accounts where id = $1`, [held]))[0]!.b).toBe(10);
    // Open accounts and a person without accounts: nothing changes.
    await sql`select app.reopen_held_accounts(${p}::uuid)`.execute(api);
    const other = (await admin<Row>(db.url, `insert into persons (country_id, household_id, role_in_household, name_en) values ($1,$2,'child','Q') returning id`, [gz, hh]))[0]!.id;
    await sql`select app.reopen_held_accounts(${other}::uuid)`.execute(api);
    // Closing again works after a reopen (closed_at is set once per closing).
    await post(p, 'payout', paid, held, 10, true);
    expect(await closedAt(held)).not.toBeNull();
  });
});
