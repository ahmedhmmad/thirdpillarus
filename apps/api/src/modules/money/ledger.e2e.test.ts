import { randomUUID } from 'node:crypto';
import { ConflictException } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Money } from '@bms/shared';
import { startHarness, type Session } from '../../../test/harness';
import { findUnguardedRoutes, listRoutes } from '../../platform/routes';
import { withTx, type RequestCtx } from '../../platform/tx';
import { RatesService } from '../rates/rates.service';
import { LedgerService } from './ledger.service';

type H = Awaited<ReturnType<typeof startHarness>>;

describe('ledger service', () => {
  let h: H;
  let gz: string;
  let eg: string;
  let finance: Session;
  let financeId: string;
  let caseWorker: Session;
  let sysAdmin: Session;
  let egFinance: Session;
  let ledger: LedgerService;
  const inGz = <T extends { set(k: string, v: string): T }>(r: T) => r.set('x-country-id', gz);
  const idem = <T extends { set(k: string, v: string): T }>(r: T, key: string = randomUUID()) => r.set('Idempotency-Key', key);
  const ctx = (): RequestCtx => ({ userId: financeId, countryIds: [gz], requestId: randomUUID() });

  async function person(country = gz): Promise<string> {
    const [hh] = await h.admin<{ id: string }>(
      `insert into households (country_id, status, family_type, intake_source, preferred_language) values ($1,'active','single_mother','staff','ar') returning id`, [country]);
    const [p] = await h.admin<{ id: string }>(
      `insert into persons (country_id, household_id, role_in_household, name_en, dob, gender) values ($1,$2,'head',$3,'1985-01-01','female') returning id`,
      [country, hh!.id, `Mother-${randomUUID().slice(0, 6)}`]);
    return p!.id;
  }
  async function wakalah(personId: string, scopes: string[] = ['orphan'], from = '2020-01-01', until: string | null = null, country = gz) {
    await h.admin(
      `insert into wakalah_authorizations (country_id, person_id, signed_by_person_id, scopes, wording_version, consent_method, staff_user_id, valid_from, valid_until)
       values ($1,$2,$2,$3::text[],'v1','signature',gen_random_uuid(),$4::date,$5::date)`,
      [country, personId, scopes, from, until]);
  }
  const receipt = (s: Session, body: object, key?: string) => idem(inGz(h.post('/api/ledger/receipts', s, body)), key);
  const held = async (personId: string, currency: string) =>
    (await h.admin<{ balance_minor: string }>(`select balance_minor::text from ledger_accounts where person_id = $1 and kind = 'held' and currency = $2`, [personId, currency]))[0]?.balance_minor;

  beforeAll(async () => {
    h = await startHarness();
    gz = h.country('GZ');
    eg = h.country('EG');
    const fu = await h.newUser([[gz, 'finance']]);
    financeId = fu.id;
    finance = await h.login(fu);
    caseWorker = await h.login(await h.newUser([[gz, 'case_worker']]));
    sysAdmin = await h.login(await h.newUser([[gz, 'system_admin']]));
    egFinance = await h.login(await h.newUser([[eg, 'finance']]));
    ledger = h.app.get(LedgerService);
  });
  afterAll(() => h?.stop());

  it('every route of the real AppModule is guarded', () => {
    expect(findUnguardedRoutes(listRoutes(h.app))).toEqual([]);
  });

  describe('receipts', () => {
    it('a receipt of 576.00 USD with donor D-2214 makes the held balance 576.00', async () => {
      const p = await person();
      await wakalah(p, ['orphan']);
      const body = { personId: p, money: { amount: '576.00', currency: 'USD' }, donorRef: 'D-2214', receivedOn: '2026-12-01', scope: 'orphan', note: 'December' };
      const key = randomUUID();
      const res = await receipt(finance, body, key).expect(201);
      expect(res.body).toMatchObject({
        kind: 'receipt', personId: p, donorRef: 'D-2214', scope: 'orphan',
        balances: [{ currency: 'USD', held: '576.00', payoutDue: '0.00', closed: false }],
      });
      expect(res.body.lines).toEqual(expect.arrayContaining([
        { account: 'held', currency: 'USD', amount: '576.00' },
        { account: 'zakat_received', currency: 'USD', amount: '-576.00' },
      ]));
      expect(await held(p, 'USD')).toBe('57600');
      // a retry with the same key returns the first result and posts nothing new
      const again = await receipt(finance, body, key).expect(201);
      expect(again.body.id).toBe(res.body.id);
      expect(await held(p, 'USD')).toBe('57600');
      const [j] = await h.admin<{ created_by: string; memo: string }>(`select created_by, memo from ledger_journals where id = $1`, [res.body.id]);
      expect(j!.created_by).toBe(financeId);
      expect(JSON.parse(j!.memo)).toEqual({ receivedOn: '2026-12-01', note: 'December' });
    });

    it('needs a wakalah active on receivedOn whose scope covers the receipt: else 422 no_wakalah', async () => {
      const p = await person();
      const body = { personId: p, money: { amount: '10.00', currency: 'ILS' }, donorRef: 'D-1', receivedOn: '2026-12-01', scope: 'rent' };
      expect((await receipt(finance, body).expect(422)).body).toEqual({
        error: 'no_wakalah', reason: 'none_on_date', date: '2026-12-01',
        message: 'This person had no wakalah in force on 2026-12-01, so zakat cannot be held for them for that date. Record a wakalah first; back-date its start if it was signed earlier.',
      });
      await wakalah(p, ['orphan']); // wrong scope
      const wrong = { error: 'no_wakalah', reason: 'scope_not_covered', scope: 'rent', date: '2026-12-01' };
      expect((await receipt(finance, body).expect(422)).body).toEqual({
        ...wrong,
        message: "This person's wakalah in force on 2026-12-01 does not cover rent. Record a wakalah that covers rent, or choose a scope their wakalah covers.",
      });
      await wakalah(p, ['rent'], '2026-12-02'); // starts the day after
      expect((await receipt(finance, body).expect(422)).body).toMatchObject(wrong);
      await wakalah(p, ['rent'], '2026-01-01', '2026-11-30'); // ended the day before
      expect((await receipt(finance, body).expect(422)).body).toMatchObject(wrong);
      expect(await held(p, 'ILS')).toBeUndefined();
      await wakalah(p, ['rent', 'school'], '2026-12-01', '2026-12-01');
      await receipt(finance, body).expect(201);
      expect(await held(p, 'ILS')).toBe('1000');
    });

    it('R23: a back-dated receipt after the wakalah was revoked is 422 no_wakalah revoked_since; a new wakalah allows it', async () => {
      const p = await person();
      const [w] = await h.admin<{ id: string }>(
        `insert into wakalah_authorizations (country_id, person_id, signed_by_person_id, scopes, wording_version, consent_method, staff_user_id, valid_from, revoked_at, revoked_by, revoke_reason)
         values ($1,$2,$2,array['orphan'],'v1','signature',gen_random_uuid(),'2026-01-01','2026-12-05 10:00+00',gen_random_uuid(),'stop') returning id`, [gz, p]);
      const body = (receivedOn: string) => ({ personId: p, money: { amount: '1.00', currency: 'USD' }, donorRef: 'D-2', receivedOn, scope: 'orphan' });
      // Revoked that day: not in force on the date at all.
      expect((await receipt(finance, body('2026-12-05')).expect(422)).body).toMatchObject({ error: 'no_wakalah', reason: 'none_on_date' });
      // In force on the date, but revoked since: zakat is no longer held for this person.
      expect((await receipt(finance, body('2026-12-04')).expect(422)).body).toEqual({
        error: 'no_wakalah', reason: 'revoked_since', wakalahId: w!.id, revokedOn: '2026-12-05', date: '2026-12-04',
        message: "This person's wakalah was revoked on 2026-12-05, so zakat can no longer be held for them. Record a new wakalah first.",
      });
      expect(await held(p, 'USD')).toBeUndefined();
      // R25: with a current wakalah starting after the date, the message says the date is too early.
      await wakalah(p, ['orphan'], '2026-12-10');
      expect((await receipt(finance, body('2026-12-04')).expect(422)).body).toEqual({
        error: 'no_wakalah', reason: 'revoked_since', wakalahId: w!.id, revokedOn: '2026-12-05', date: '2026-12-04', newerWakalahFrom: '2026-12-10',
        message: "The wakalah in force on 2026-12-04 was revoked on 2026-12-05, and this person's current wakalah starts on 2026-12-10, after that date. "
          + 'Zakat can be held for them only from 2026-12-10: check the date, or use 2026-12-10 or later.',
      });
      await receipt(finance, body('2026-12-10')).expect(201);
      await wakalah(p, ['orphan'], '2026-01-01');
      await receipt(finance, body('2026-12-04')).expect(201);
    });

    it('refuses a future receivedOn, and a person of another country is 404', async () => {
      const p = await person();
      await wakalah(p);
      const body = { personId: p, money: { amount: '1.00', currency: 'USD' }, donorRef: 'D-3', receivedOn: '2999-01-01', scope: 'orphan' };
      expect((await receipt(finance, body).expect(422)).body).toMatchObject({ error: 'future_date' });
      const other = await person(eg);
      await wakalah(other, ['orphan'], '2020-01-01', null, eg);
      await receipt(finance, { ...body, personId: other, receivedOn: '2026-12-01' }).expect(404);
      await idem(h.post('/api/ledger/receipts', egFinance, { ...body, receivedOn: '2026-12-01' }).set('x-country-id', eg)).expect(404);
    });

    it('a Case Worker and a System Admin get 403', async () => {
      const p = await person();
      await wakalah(p);
      const body = { personId: p, money: { amount: '1.00', currency: 'USD' }, donorRef: 'D-4', receivedOn: '2026-12-01', scope: 'orphan' };
      await receipt(caseWorker, body).expect(403);
      await receipt(sysAdmin, body).expect(403);
      await idem(inGz(h.post('/api/ledger/opening-balances', sysAdmin, { personId: p, money: { amount: '1.00', currency: 'USD' }, sourceRef: 'X', asOf: '2026-12-01' }))).expect(403);
      await idem(inGz(h.post('/api/ledger/conversions', caseWorker, { personId: p, from: { amount: '1.00', currency: 'USD' }, toCurrency: 'ILS', reason: 'family asked for shekels' }))).expect(403);
      expect(await held(p, 'USD')).toBeUndefined();
    });

    it('validates the body with 422', async () => {
      const p = await person();
      await wakalah(p);
      const ok = { personId: p, money: { amount: '1.00', currency: 'USD' }, donorRef: 'D-5', receivedOn: '2026-12-01', scope: 'orphan' };
      await receipt(finance, { ...ok, donorRef: 'Ahmad Haddad' }).expect(422);
      await receipt(finance, { ...ok, money: { amount: '0.00', currency: 'USD' } }).expect(422);
      await receipt(finance, { ...ok, money: { amount: '1.001', currency: 'USD' } }).expect(422);
    });
  });

  describe('opening balances', () => {
    it('posts held +X / zakat_received -X with the source reference; needs an active wakalah on asOf', async () => {
      const p = await person();
      const body = { personId: p, money: { amount: '1250.500', currency: 'JOD' }, sourceRef: 'Old ledger p.14', asOf: '2026-11-30' };
      expect((await idem(inGz(h.post('/api/ledger/opening-balances', finance, body))).expect(422)).body).toMatchObject({ error: 'no_wakalah' });
      await wakalah(p, ['school'], '2026-01-01');
      const res = await idem(inGz(h.post('/api/ledger/opening-balances', finance, body))).expect(201);
      expect(res.body).toMatchObject({ kind: 'opening_balance', sourceRef: 'Old ledger p.14', balances: [{ currency: 'JOD', held: '1250.500' }] });
      expect(await held(p, 'JOD')).toBe('1250500');
    });

    it('R23: an opening balance dated before a since-revoked wakalah is 422 no_wakalah revoked_since', async () => {
      const p = await person();
      const [w] = await h.admin<{ id: string }>(
        `insert into wakalah_authorizations (country_id, person_id, signed_by_person_id, scopes, wording_version, consent_method, staff_user_id, valid_from, revoked_at, revoked_by, revoke_reason)
         values ($1,$2,$2,array['school'],'v1','signature',gen_random_uuid(),'2026-01-01','2026-12-10 10:00+00',gen_random_uuid(),'stop') returning id`, [gz, p]);
      const body = { personId: p, money: { amount: '5.000', currency: 'JOD' }, sourceRef: 'Old ledger p.15', asOf: '2026-11-30' };
      expect((await idem(inGz(h.post('/api/ledger/opening-balances', finance, body))).expect(422)).body)
        .toMatchObject({ error: 'no_wakalah', reason: 'revoked_since', wakalahId: w!.id, revokedOn: '2026-12-10' });
      expect(await held(p, 'JOD')).toBeUndefined();
    });
  });

  describe('spends', () => {
    it('two concurrent spends of 100 ILS against a 100 ILS balance: exactly one succeeds, the other is 409 insufficient_balance, final balance 0', async () => {
      const p = await person();
      await wakalah(p);
      await receipt(finance, { personId: p, money: { amount: '100.00', currency: 'ILS' }, donorRef: 'D-6', receivedOn: '2026-12-01', scope: 'orphan' }).expect(201);
      const spend = { kind: 'spend' as const, personId: p, lines: [
        { kind: 'held' as const, money: Money.parse('-100.00', 'ILS') },
        { kind: 'zakat_paid_out' as const, money: Money.parse('100.00', 'ILS') },
      ] };
      // A holds the account lock; B starts while A is open and must wait on it; then A commits.
      let releaseA!: () => void;
      const aHolding = new Promise<void>((r) => { releaseA = r; });
      let aPosted!: () => void;
      const aReady = new Promise<void>((r) => { aPosted = r; });
      const a = withTx(ctx(), async (tx) => {
        const r = await ledger.post(tx, ctx(), spend);
        aPosted();
        await aHolding;
        return r;
      });
      await aReady;
      const b = withTx(ctx(), (tx) => ledger.post(tx, ctx(), spend));
      for (let i = 0; i < 100; i++) {
        const [w] = await h.admin<{ n: number }>(`select count(*)::int as n from pg_stat_activity where wait_event_type = 'Lock' and usename is not null`);
        if (w!.n > 0) break;
        await new Promise((r) => setTimeout(r, 50));
      }
      const [w] = await h.admin<{ n: number }>(`select count(*)::int as n from pg_stat_activity where wait_event_type = 'Lock'`);
      expect(w!.n).toBeGreaterThan(0); // B is queued behind A's lock
      releaseA();
      const results = await Promise.allSettled([a, b]);
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      const rejected = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
      expect(rejected).toHaveLength(1);
      expect(rejected[0]!.reason).toBeInstanceOf(ConflictException);
      expect((rejected[0]!.reason as ConflictException).getResponse()).toMatchObject({ error: 'insufficient_balance' });
      expect(await held(p, 'ILS')).toBe('0');
    });

    it('a spend on a closed held account is 409 account_closed', async () => {
      const p = await person();
      await wakalah(p);
      await receipt(finance, { personId: p, money: { amount: '5.00', currency: 'ILS' }, donorRef: 'D-7', receivedOn: '2026-12-01', scope: 'orphan' }).expect(201);
      await withTx(ctx(), async (tx) => {
        await ledger.post(tx, ctx(), { kind: 'payout', personId: p, lines: [
          { kind: 'held', money: Money.parse('-5.00', 'ILS') }, { kind: 'zakat_paid_out', money: Money.parse('5.00', 'ILS') },
        ] });
        const { sql } = await import('kysely');
        await sql`select app.close_held_accounts(${p}::uuid)`.execute(tx);
      });
      const err = await withTx(ctx(), (tx) => ledger.post(tx, ctx(), { kind: 'receipt', personId: p, donorRef: 'D-8', lines: [
        { kind: 'held', money: Money.parse('1.00', 'ILS') }, { kind: 'zakat_received', money: Money.parse('-1.00', 'ILS') },
      ] })).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ConflictException);
      expect((err as ConflictException).getResponse()).toMatchObject({ error: 'account_closed' });
      const bal = await withTx(ctx(), (tx) => ledger.balances(tx, p));
      expect(bal).toEqual([{ currency: 'ILS', held: '0.00', payoutDue: '0.00', closed: true }]);
    });

    it('an unbalanced journal is a programming error, not a 409', async () => {
      const p = await person();
      await wakalah(p);
      const err = await withTx(ctx(), (tx) => ledger.post(tx, ctx(), { kind: 'receipt', personId: p, donorRef: 'D-9', lines: [
        { kind: 'held', money: Money.parse('1.00', 'ILS') }, { kind: 'zakat_received', money: Money.parse('-0.50', 'ILS') },
      ] })).catch((e: unknown) => e);
      expect(err).not.toBeInstanceOf(ConflictException);
      expect(String((err as Error).message)).toMatch(/journal_unbalanced/);
    });
  });

  describe('conversions', () => {
    it('370.00 ILS at 0.27 USD/ILS gives held ILS -370.00 and held USD +99.90; each currency sums to zero; both rate ids in memo', async () => {
      await h.admin(`insert into rates (rate_date, currency, usd_per_unit, source, status) values (current_date - 1, 'ILS', 0.27, 'manual', 'confirmed')`);
      const p = await person();
      await wakalah(p);
      await receipt(finance, { personId: p, money: { amount: '400.00', currency: 'ILS' }, donorRef: 'D-10', receivedOn: '2026-12-01', scope: 'orphan' }).expect(201);
      const res = await idem(inGz(h.post('/api/ledger/conversions', finance, {
        personId: p, from: { amount: '370.00', currency: 'ILS' }, toCurrency: 'USD', reason: 'family asked for dollars',
      }))).expect(201);
      expect(res.body.kind).toBe('conversion');
      expect(res.body.lines).toEqual(expect.arrayContaining([
        { account: 'held', currency: 'ILS', amount: '-370.00' },
        { account: 'fx', currency: 'ILS', amount: '370.00' },
        { account: 'held', currency: 'USD', amount: '99.90' },
        { account: 'fx', currency: 'USD', amount: '-99.90' },
      ]));
      expect(await held(p, 'ILS')).toBe('3000');
      expect(await held(p, 'USD')).toBe('9990');
      const sums = await h.admin<{ currency: string; s: string }>(
        `select currency, sum(amount_minor)::text as s from ledger_entries where journal_id = $1 group by currency order by currency`, [res.body.id]);
      expect(sums).toEqual([{ currency: 'ILS', s: '0' }, { currency: 'USD', s: '0' }]);
      const [ils] = await h.admin<{ id: string }>(`select id from rates where currency = 'ILS' and status = 'confirmed' order by rate_date desc limit 1`);
      expect(JSON.parse(res.body.memo)).toMatchObject({ reason: 'family asked for dollars', fromRateId: ils!.id, toRateId: null, fromUsdPerUnit: '0.2700000000', toUsdPerUnit: '1' });
    });

    it('RatesService.rateOn (in a transaction) picks the same rate as rateFor for a currency, date and country', async () => {
      const rates = h.app.get(RatesService);
      await h.admin(`insert into rates (rate_date, currency, country_id, usd_per_unit, source, status)
                     values ('2026-11-20', 'XAU', null, 80, 'manual', 'confirmed'), ('2026-11-20', 'XAU', $1, 81, 'manual', 'confirmed')`, [gz]);
      const [local] = await h.admin<{ id: string }>(`select id from rates where currency = 'XAU' and country_id = $1 and rate_date = '2026-11-20'`, [gz]);
      const today = new Date().toISOString().slice(0, 10);
      for (const [currency, date] of [['XAU', '2026-11-21'], ['ILS', today]] as const) {
        const viaFor = await rates.rateFor(ctx(), currency, date, gz);
        const viaOn = await withTx(ctx(), (tx) => rates.rateOn(tx, currency, date, gz));
        expect(viaOn?.id).toBeDefined();
        expect(viaOn?.id).toBe(viaFor?.id);
      }
      expect((await withTx(ctx(), (tx) => rates.rateOn(tx, 'XAU', '2026-11-21', gz)))?.id).toBe(local!.id); // the local row wins
    });

    it('JOD to ILS goes through USD and rounds half-even at the target digits', async () => {
      await h.admin(`insert into rates (rate_date, currency, usd_per_unit, source, status) values (current_date - 1, 'JOD', 1.41, 'manual', 'confirmed')`);
      const p = await person();
      await wakalah(p);
      await idem(inGz(h.post('/api/ledger/opening-balances', finance, { personId: p, money: { amount: '10.000', currency: 'JOD' }, sourceRef: 'S', asOf: '2026-12-01' }))).expect(201);
      // 1.000 JOD = 1.41 USD = 1.41 / 0.27 ILS = 5.2222... ILS -> 5.22
      const res = await idem(inGz(h.post('/api/ledger/conversions', finance, {
        personId: p, from: { amount: '1.000', currency: 'JOD' }, toCurrency: 'ILS', reason: 'shekels for rent',
      }))).expect(201);
      expect(res.body.lines).toEqual(expect.arrayContaining([{ account: 'held', currency: 'ILS', amount: '5.22' }]));
      expect(await held(p, 'JOD')).toBe('9000');
    });

    it('refuses the same currency, a missing rate, and an overdraft', async () => {
      const p = await person();
      await wakalah(p);
      await receipt(finance, { personId: p, money: { amount: '10.00', currency: 'ILS' }, donorRef: 'D-11', receivedOn: '2026-12-01', scope: 'orphan' }).expect(201);
      const conv = (from: object, toCurrency: string) =>
        idem(inGz(h.post('/api/ledger/conversions', finance, { personId: p, from, toCurrency, reason: 'a valid reason' })));
      expect((await conv({ amount: '1.00', currency: 'ILS' }, 'ILS').expect(422)).body).toMatchObject({ error: 'same_currency' });
      expect((await conv({ amount: '1.00', currency: 'ILS' }, 'EGP').expect(422)).body).toMatchObject({ error: 'no_rate' });
      expect((await conv({ amount: '11.00', currency: 'ILS' }, 'USD').expect(409)).body).toMatchObject({ error: 'insufficient_balance' });
      expect(await held(p, 'ILS')).toBe('1000');
    });
  });
});
