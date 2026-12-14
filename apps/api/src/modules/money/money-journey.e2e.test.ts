import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startHarness, type Session } from '../../../test/harness';

type H = Awaited<ReturnType<typeof startHarness>>;

/**
 * Phase 3a money journey, end to end over HTTP with the right role at each step:
 * Finance receipt -> Finance held spend -> Case Worker sadaqah one-off -> Case Worker requests, Country Manager approves
 * the reversal -> Finance revokes the wakalah and pays out the rest. Then the database facts that make it money-safe.
 */
describe('Phase 3a money journey', () => {
  let h: H;
  let gz: string;
  let caseWorker: Session;
  let cm: Session;
  let finance: Session;
  let ids: { caseWorker: string; cm: string; finance: string };
  const inGz = <T extends { set(k: string, v: string): T }>(r: T) => r.set('x-country-id', gz);
  const idem = <T extends { set(k: string, v: string): T }>(r: T) => r.set('Idempotency-Key', randomUUID());

  beforeAll(async () => {
    h = await startHarness();
    gz = h.country('GZ');
    const cw = await h.newUser([[gz, 'case_worker']]);
    const c = await h.newUser([[gz, 'country_manager']]);
    const f = await h.newUser([[gz, 'finance']]);
    ids = { caseWorker: cw.id, cm: c.id, finance: f.id };
    [caseWorker, cm, finance] = [await h.login(cw), await h.login(c), await h.login(f)];
    await h.admin(`insert into rates (rate_date, currency, usd_per_unit, source, status) values ('2026-11-10','ILS',0.2702702703,'manual','confirmed')`);
  });
  afterAll(() => h?.stop());

  it('receipt, held spend, sadaqah one-off, approved reversal, revoke and payout: journals balance, accounts end at 0, audit has one row per write', async () => {
    const [prog] = await h.admin<{ id: string }>(`insert into programs (code, name_ar, name_en, one_off) values ('JRN1','j','j',true) returning id`);
    await h.admin(`insert into program_countries (program_id, country_id) values ($1,$2)`, [prog!.id, gz]);
    const [hh] = await h.admin<{ id: string }>(
      `insert into households (country_id, status, family_type, intake_source, preferred_language) values ($1,'active','single_mother','staff','ar') returning id`, [gz]);
    const person = async (role: string, dob: string, gender: string) =>
      (await h.admin<{ id: string }>(
        `insert into persons (country_id, household_id, role_in_household, name_en, dob, gender) values ($1,$2,$3,$4,$5,$6) returning id`,
        [gz, hh!.id, role, `P-${randomUUID().slice(0, 6)}`, dob, gender]))[0]!.id;
    const mother = await person('head', '1985-01-01', 'female');
    const child = await person('child', '2015-01-01', 'female');
    const [a] = await h.admin<{ id: string }>(
      `insert into zakat_assessments (country_id, person_id, answers, outcome, reasons, change_reason_kind) values ($1,$2,'{}'::jsonb,'eligible','{x}','intake') returning id`, [gz, child]);
    await h.admin(`insert into zakat_eligibility_determinations (country_id, person_id, status, valid_from, assessment_id) values ($1,$2,'eligible','2020-01-01',$3)`, [gz, child, a!.id]);
    const [w] = await h.admin<{ id: string }>(
      `insert into wakalah_authorizations (country_id, person_id, signed_by_person_id, scopes, wording_version, consent_method, staff_user_id, valid_from)
       values ($1,$2,$2,array['orphan'],'v1','signature',gen_random_uuid(),'2020-01-01') returning id`, [gz, child]);

    // 1. Finance records a 100.00 USD receipt for the child (orphan wakalah).
    const receipt = await idem(inGz(h.post('/api/ledger/receipts', finance, {
      personId: child, money: { amount: '100.00', currency: 'USD' }, donorRef: 'D-2214', receivedOn: '2026-11-01', scope: 'orphan',
    }))).expect(201);

    // 2. Finance spends 60.00 of it as held trust.
    const spend = await idem(inGz(h.post('/api/assistance-events', finance, {
      personId: child, collectedByPersonId: mother, programId: prog!.id, type: 'education', method: 'cash',
      money: { amount: '60.00', currency: 'USD' }, fund: 'zakat', fundingSource: 'held_trust', eventDate: '2026-11-10',
    }))).expect(201);

    // 3. A Case Worker logs a sadaqah one-off for the mother: 555.00 ILS = 150.00 USD.
    const sadaqah = await idem(inGz(h.post('/api/assistance-events', caseWorker, {
      personId: mother, collectedByPersonId: mother, programId: prog!.id, type: 'food_parcel', method: 'cash',
      money: { amount: '555.00', currency: 'ILS' }, fund: 'sadaqah', fundingSource: 'pool', eventDate: '2026-11-12',
    }))).expect(201);
    expect(sadaqah.body).toMatchObject({ amount: '555.00', usdAmount: '150.00' });

    // 4. The Case Worker asks for a reversal; a Country Manager (not the author) approves it.
    const req = await idem(inGz(h.post('/api/reversals', caseWorker, { target: 'event', targetId: sadaqah.body.id, reason: 'logged against the wrong person' }))).expect(201);
    expect(req.body).toMatchObject({ needs: ['country_manager'] });
    const done = await idem(inGz(h.post(`/api/reversals/${req.body.id}/decision`, cm, { decision: 'approve' }))).expect(201);
    expect(done.body).toMatchObject({ status: 'done' });

    // 5. Finance revokes the wakalah and pays out the 40.00 left.
    const payout = await idem(inGz(h.post('/api/ledger/revoke-payout', finance, { wakalahId: w!.id, reason: 'family moved abroad', method: 'bank_transfer', reference: 'TX-1' }))).expect(201);
    expect(payout.body).toMatchObject({ closed: true, balances: [{ currency: 'USD', held: '0.00', payoutDue: '0.00', closed: true }] });

    // Every journal balances per currency.
    const unbalanced = await h.admin(
      `select journal_id from ledger_entries group by journal_id, currency having sum(amount_minor) <> 0`);
    expect(unbalanced).toEqual([]);
    const journals = await h.admin<{ kind: string }>(`select kind from ledger_journals where person_id = $1 order by created_at, id`, [child]);
    expect(journals.map((j) => j.kind)).toEqual(['receipt', 'spend', 'payout']);

    // The child's account is 0 and closed; the 100 in = 60 spent + 40 paid out.
    const [held] = await h.admin<{ b: string; closed: boolean; entries: string }>(
      `select a.balance_minor::text as b, a.closed_at is not null as closed, (select coalesce(sum(amount_minor),0) from ledger_entries where account_id = a.id)::text as entries
         from ledger_accounts a where a.person_id = $1 and a.kind = 'held' and a.currency = 'USD'`, [child]);
    expect(held).toEqual({ b: '0', closed: true, entries: '0' });
    const [due] = await h.admin<{ b: string }>(`select balance_minor::text as b from ledger_accounts where person_id = $1 and kind = 'payout_due' and currency = 'USD'`, [child]);
    expect(due?.b ?? '0').toBe('0');

    // The mother's USD total is 0: the sadaqah event and its reversal cancel.
    const [mom] = await h.admin<{ t: string; n: string }>(`select coalesce(sum(usd_amount_minor),0)::text as t, count(*)::text as n from assistance_events where person_id = $1`, [mother]);
    expect(mom).toEqual({ t: '0', n: '2' });
    const [orig] = await h.admin<{ status: string }>(`select status from assistance_events where id = $1`, [sadaqah.body.id]);
    expect(orig!.status).toBe('reversed');
    // Pool sadaqah never touches the ledger: the child's spend is the only event journal.
    const [evJournals] = await h.admin<{ n: string }>(`select count(*)::text as n from ledger_journals where person_id = $1`, [mother]);
    expect(evJournals!.n).toBe('0');

    // The wakalah is revoked, with the payout in the same write.
    const [wk] = await h.admin<{ revoked: boolean }>(`select revoked_at is not null as revoked from wakalah_authorizations where id = $1`, [w!.id]);
    expect(wk!.revoked).toBe(true);

    // Audit: the exact set of row-audit entries (action and actor, in order) for every record the journey touched.
    // A missing, extra or duplicated row fails. The wakalah was inserted by the test setup, so its INSERT has no user.
    const who = new Map<string | null, string>([[ids.finance, 'finance'], [ids.caseWorker, 'caseWorker'], [ids.cm, 'cm'], [null, 'setup']]);
    const rows = await h.admin<{ table_name: string; row_id: string; action: string; user_id: string | null }>(
      `select table_name, row_id, action, user_id from audit_log
        where kind = 'row' and table_name in ('assistance_events','ledger_journals','ledger_entries','ledger_accounts','reversal_requests','wakalah_authorizations')
        order by id`);
    const actual: Record<string, string[]> = {};
    for (const r of rows) (actual[`${r.table_name}:${r.row_id}`] ??= []).push(`${r.action}:${who.get(r.user_id) ?? r.user_id}`);

    const expected: Record<string, string[]> = {};
    const expect1 = (table: string, id: string, actions: string[]) => { expected[`${table}:${id}`] = actions; };
    expect1('wakalah_authorizations', w!.id, ['INSERT:setup', 'UPDATE:finance']);
    expect1('assistance_events', spend.body.id, ['INSERT:finance']);
    expect1('assistance_events', sadaqah.body.id, ['INSERT:caseWorker', 'UPDATE:cm']); // becomes reversed
    expect1('assistance_events', done.body.reversalEventId, ['INSERT:cm']);
    expect1('reversal_requests', req.body.id, ['INSERT:caseWorker', 'UPDATE:cm', 'UPDATE:cm']); // approved, then done
    for (const j of await h.admin<{ id: string }>(`select id from ledger_journals`)) expect1('ledger_journals', j.id, ['INSERT:finance']);
    for (const e of await h.admin<{ id: string }>(`select id from ledger_entries`)) expect1('ledger_entries', e.id, ['INSERT:finance']);
    for (const a of await h.admin<{ id: string; kind: string }>(`select id, kind from ledger_accounts`)) {
      // The held account: created, balance after receipt, spend and payout, then closed. Organization accounts have no cached balance.
      expect1('ledger_accounts', a.id, a.kind === 'held'
        ? ['INSERT:finance', 'UPDATE:finance', 'UPDATE:finance', 'UPDATE:finance', 'UPDATE:finance']
        : ['INSERT:finance']);
    }
    expect(Object.keys(expected)).toHaveLength(1 + 3 + 1 + 3 + 6 + 3); // wakalah, events, request, journals, entries, accounts
    expect(actual).toEqual(expected);
  });
});
