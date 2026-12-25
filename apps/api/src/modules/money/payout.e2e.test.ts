import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'kysely';
import { Money } from '@bms/shared';
import { startHarness, type Session } from '../../../test/harness';
import { findUnguardedRoutes, listRoutes } from '../../platform/routes';
import { withTx } from '../../platform/tx';
import { WakalahService } from '../zakat/wakalah.service';
import { LedgerService } from './ledger.service';

type H = Awaited<ReturnType<typeof startHarness>>;
type JLine = { account: string; currency: string; amount: string };
/** Journal lines come back in entry-id (random) order; compare them sorted by account. */
const byAccount = (ls: JLine[]) => [...ls].sort((a, b) => a.account.localeCompare(b.account));

describe('wakalah revocation with payout (plan call 11)', () => {
  let h: H;
  let gz: string;
  let eg: string;
  let caseWorker: Session;
  let cm: Session;
  let fin1: Session;
  let fin1Id: string;
  let fin2: Session;
  let egFin: Session;
  let oneOff: string;
  const inGz = <T extends { set(k: string, v: string): T }>(r: T) => r.set('x-country-id', gz);
  const idem = <T extends { set(k: string, v: string): T }>(r: T, key: string = randomUUID()) => r.set('Idempotency-Key', key);
  const revokePayout = (s: Session, body: object, key?: string) => idem(inGz(h.post('/api/ledger/revoke-payout', s, body)), key);
  const payoutDue = (s: Session, body: object, key?: string) => idem(inGz(h.post('/api/ledger/payout-due', s, body)), key);
  const phase2Revoke = (s: Session, id: string) => inGz(h.post(`/api/wakalah/${id}/revoke`, s, { reason: 'moved away' }));
  const receipt = (personId: string, amount: string, currency = 'USD') =>
    idem(inGz(h.post('/api/ledger/receipts', fin1, {
      personId, money: { amount, currency }, donorRef: 'D-2214', receivedOn: '2026-11-01', scope: 'orphan',
    })));

  async function person(): Promise<string> {
    const [hh] = await h.admin<{ id: string }>(
      `insert into households (country_id, status, family_type, intake_source, preferred_language) values ($1,'active','single_mother','staff','ar') returning id`, [gz]);
    const [p] = await h.admin<{ id: string }>(
      `insert into persons (country_id, household_id, role_in_household, name_en, dob, gender) values ($1,$2,'head',$3,'1985-01-01','female') returning id`,
      [gz, hh!.id, `P-${randomUUID().slice(0, 6)}`]);
    return p!.id;
  }
  async function wakalah(personId: string): Promise<string> {
    const [w] = await h.admin<{ id: string }>(
      `insert into wakalah_authorizations (country_id, person_id, signed_by_person_id, scopes, wording_version, consent_method, staff_user_id, valid_from)
       values ($1,$2,$2,array['orphan'],'v1','signature',gen_random_uuid(),'2020-01-01') returning id`, [gz, personId]);
    return w!.id;
  }
  const account = async (personId: string, kind: 'held' | 'payout_due', currency = 'USD') =>
    (await h.admin<{ b: string; closed: boolean }>(
      `select balance_minor::text as b, closed_at is not null as closed from ledger_accounts where person_id = $1 and kind = $2 and currency = $3`,
      [personId, kind, currency]))[0];
  const journals = (personId: string) =>
    h.admin<{ id: string; kind: string; memo: string | null; created_at: Date }>(
      `select id, kind, memo, created_at from ledger_journals where person_id = $1 and kind = 'payout' order by created_at, id`, [personId]);
  const revokedAt = async (id: string) => (await h.admin<{ r: Date | null }>(`select revoked_at as r from wakalah_authorizations where id = $1`, [id]))[0]!.r;

  beforeAll(async () => {
    h = await startHarness();
    gz = h.country('GZ');
    eg = h.country('EG');
    caseWorker = await h.login(await h.newUser([[gz, 'case_worker']]));
    cm = await h.login(await h.newUser([[gz, 'country_manager']]));
    const f1 = await h.newUser([[gz, 'finance']]);
    fin1Id = f1.id;
    fin1 = await h.login(f1);
    fin2 = await h.login(await h.newUser([[gz, 'finance']]));
    egFin = await h.login(await h.newUser([[eg, 'finance']]));
    const [p] = await h.admin<{ id: string }>(`insert into programs (code, name_ar, name_en, one_off) values ('PAY1','p','p',true) returning id`);
    oneOff = p!.id;
    await h.admin(`insert into program_countries (program_id, country_id) values ($1,$2)`, [oneOff, gz]);
  });
  afterAll(() => h?.stop());

  it('every route of the real AppModule is guarded', () => {
    expect(findUnguardedRoutes(listRoutes(h.app))).toEqual([]);
  });

  it('a Case Worker revoking the only wakalah of a person holding 324.00 USD is 409 held_balance, saying who can proceed', async () => {
    const p = await person();
    const w = await wakalah(p);
    await receipt(p, '324.00').expect(201);
    const res = await phase2Revoke(caseWorker, w).expect(409);
    expect(res.body).toEqual({
      error: 'held_balance',
      balances: [{ currency: 'USD', amount: '324.00' }],
      requiredPermission: 'ledger_payout_revoke',
      message: 'This person still has 324.00 USD of held zakat. Revoking their last wakalah needs the balance paid out first. '
        + "Ask Finance to use 'Revoke wakalah & pay out balance' on the Wakalah & held zakat page.",
    });
    expect(await revokedAt(w)).toBeNull();
    // Finance cannot use the Phase 2 route (records_edit), and the Case Worker cannot pay out.
    await phase2Revoke(fin1, w).expect(403);
    await revokePayout(caseWorker, { wakalahId: w, reason: 'moved away', method: 'cash' }).expect(403);
  });

  it('Finance revoke-payout revokes, posts a 324.00 payout, closes the account; a receipt is then refused; a new wakalah reopens it', async () => {
    const p = await person();
    const w = await wakalah(p);
    await receipt(p, '324.00').expect(201);
    const res = await revokePayout(fin1, { wakalahId: w, reason: 'family moved abroad', method: 'bank_transfer', reference: 'TX-88' }).expect(201);
    expect(res.body.wakalah).toMatchObject({ id: w, personId: p, revokeReason: 'family moved abroad', revokedAt: expect.any(String) });
    expect(res.body.closed).toBe(true);
    expect(res.body.payouts).toHaveLength(1);
    expect(res.body.payouts[0]).toMatchObject({ kind: 'payout', personId: p });
    expect(byAccount(res.body.payouts[0].lines)).toEqual([
      { account: 'held', currency: 'USD', amount: '-324.00' }, { account: 'zakat_paid_out', currency: 'USD', amount: '324.00' },
    ]);
    expect(JSON.parse(res.body.payouts[0].memo)).toEqual({ reason: 'family moved abroad', method: 'bank_transfer', reference: 'TX-88', wakalahId: w });
    expect(res.body.balances).toEqual([{ currency: 'USD', held: '0.00', payoutDue: '0.00', closed: true }]);
    expect(await account(p, 'held')).toEqual({ b: '0', closed: true });
    expect(await revokedAt(w)).not.toBeNull();

    // R23: the revoked wakalah no longer lets zakat be held, even for a date it covered.
    const late = await receipt(p, '10.00').expect(422);
    expect(late.body).toMatchObject({ error: 'no_wakalah', reason: 'revoked_since', wakalahId: w });

    // Ruling R21: a new wakalah (Phase 2 form) reopens the held accounts, and receipts work again.
    await inGz(h.post(`/api/persons/${p}/wakalah`, caseWorker, { scopes: ['orphan'], consentMethod: 'signature', wordingVersion: 'v0.1', validFrom: '2026-01-01' })).expect(201);
    expect(await account(p, 'held')).toEqual({ b: '0', closed: false });
    await receipt(p, '10.00').expect(201);
    expect(await account(p, 'held')).toEqual({ b: '1000', closed: false });
  });

  it('with another wakalah still active, revoke-payout revokes only that one and posts nothing', async () => {
    const p = await person();
    const w1 = await wakalah(p);
    const w2 = await wakalah(p);
    await receipt(p, '50.00').expect(201);
    const res = await revokePayout(fin1, { wakalahId: w1, reason: 'replaced by a newer wakalah', method: 'cash' }).expect(201);
    expect(res.body).toMatchObject({ payouts: [], closed: false, balances: [{ currency: 'USD', held: '50.00', closed: false }] });
    expect(await revokedAt(w1)).not.toBeNull();
    expect(await revokedAt(w2)).toBeNull();
    expect(await journals(p)).toEqual([]);
    // The Phase 2 route may revoke a wakalah that is not the last one; the last one now needs the payout.
    const w3 = await wakalah(p);
    await phase2Revoke(caseWorker, w3).expect(201);
    expect((await phase2Revoke(caseWorker, w2).expect(409)).body.error).toBe('held_balance');
  });

  it('R24: a wakalah starting later counts as still active: revoke-payout of the current one posts nothing and leaves the accounts open', async () => {
    const p = await person();
    const current = await wakalah(p);
    const [future] = await h.admin<{ id: string }>(
      `insert into wakalah_authorizations (country_id, person_id, signed_by_person_id, scopes, wording_version, consent_method, staff_user_id, valid_from)
       values ($1,$2,$2,array['orphan'],'v1','signature',gen_random_uuid(),current_date + 30) returning id`, [gz, p]);
    // An ended one does not count.
    await h.admin(
      `insert into wakalah_authorizations (country_id, person_id, signed_by_person_id, scopes, wording_version, consent_method, staff_user_id, valid_from, valid_until)
       values ($1,$2,$2,array['orphan'],'v1','signature',gen_random_uuid(),'2020-01-01','2020-12-31')`, [gz, p]);
    await receipt(p, '75.00').expect(201);
    const res = await revokePayout(fin1, { wakalahId: current, reason: 'replaced by the renewed wakalah', method: 'cash' }).expect(201);
    expect(res.body).toMatchObject({ payouts: [], closed: false, balances: [{ currency: 'USD', held: '75.00', closed: false }] });
    expect(await journals(p)).toEqual([]);
    expect(await account(p, 'held')).toEqual({ b: '7500', closed: false });
    // The future one is now the last: the Phase 2 route refuses it while money is held.
    expect((await phase2Revoke(caseWorker, future!.id).expect(409)).body.error).toBe('held_balance');
  });

  it('a person holding ILS and USD gets two payout journals in one transaction', async () => {
    const p = await person();
    const w = await wakalah(p);
    await receipt(p, '120.50', 'ILS').expect(201);
    await receipt(p, '30.00', 'USD').expect(201);
    const res = await revokePayout(fin1, { wakalahId: w, reason: 'no longer in the program', method: 'cash' }).expect(201);
    expect(res.body.payouts.map((j: { lines: JLine[] }) => byAccount(j.lines))).toEqual([
      [{ account: 'held', currency: 'ILS', amount: '-120.50' }, { account: 'zakat_paid_out', currency: 'ILS', amount: '120.50' }],
      [{ account: 'held', currency: 'USD', amount: '-30.00' }, { account: 'zakat_paid_out', currency: 'USD', amount: '30.00' }],
    ]);
    const js = await journals(p);
    expect(js).toHaveLength(2);
    // created_at is the transaction time, so equal times mean one transaction.
    expect(js[0]!.created_at.getTime()).toBe(js[1]!.created_at.getTime());
    expect(await account(p, 'held', 'ILS')).toEqual({ b: '0', closed: true });
    expect(await account(p, 'held', 'USD')).toEqual({ b: '0', closed: true });
  });

  it('a retry with the same Idempotency-Key returns the first result and posts once', async () => {
    const p = await person();
    const w = await wakalah(p);
    await receipt(p, '20.00').expect(201);
    const key = randomUUID();
    const body = { wakalahId: w, reason: 'asked to stop', method: 'cash' };
    const a = await revokePayout(fin1, body, key).expect(201);
    const b = await revokePayout(fin1, body, key).expect(201);
    expect(b.body).toEqual(a.body);
    expect(await journals(p)).toHaveLength(1);
  });

  it('refusals say why: wakalah_not_found, wakalah_revoked; a person with nothing held is revoked and closed with no payout', async () => {
    const missing = await revokePayout(fin1, { wakalahId: randomUUID(), reason: 'x', method: 'cash' }).expect(404);
    expect(missing.body).toMatchObject({ error: 'wakalah_not_found', message: expect.stringMatching(/does not exist in the selected country/) });
    const p = await person();
    const w = await wakalah(p);
    // another country's Finance user sees nothing
    expect((await idem(h.post('/api/ledger/revoke-payout', egFin, { wakalahId: w, reason: 'x', method: 'cash' }).set('x-country-id', eg)).expect(404)).body.error)
      .toBe('wakalah_not_found');
    const ok = await revokePayout(fin1, { wakalahId: w, reason: 'asked to stop', method: 'cash' }).expect(201);
    expect(ok.body).toMatchObject({ payouts: [], closed: true, balances: [] });
    const again = await revokePayout(fin2, { wakalahId: w, reason: 'asked to stop', method: 'cash' }).expect(409);
    expect(again.body).toMatchObject({ error: 'wakalah_revoked', revokedAt: expect.any(String), message: expect.stringMatching(/already revoked/) });
    expect((await phase2Revoke(caseWorker, w).expect(409)).body.error).toBe('wakalah_revoked');
    expect((await phase2Revoke(caseWorker, randomUUID()).expect(404)).body.error).toBe('wakalah_not_found');
    await revokePayout(fin1, { wakalahId: w, reason: 'x', method: 'in_kind' }).expect(422);
  });

  async function eligible(p: string) {
    const [a] = await h.admin<{ id: string }>(
      `insert into zakat_assessments (country_id, person_id, answers, outcome, reasons, change_reason_kind) values ($1,$2,'{}'::jsonb,'eligible','{x}','intake') returning id`, [gz, p]);
    await h.admin(`insert into zakat_eligibility_determinations (country_id, person_id, status, valid_from, assessment_id) values ($1,$2,'eligible','2020-01-01',$3)`, [gz, p, a!.id]);
  }
  const heldSpend = (p: string, amount: string) => idem(inGz(h.post('/api/assistance-events', fin1, {
    personId: p, collectedByPersonId: p, programId: oneOff, type: 'education', method: 'cash',
    money: { amount, currency: 'USD' }, fund: 'zakat', fundingSource: 'held_trust', eventDate: '2026-11-10',
  })));
  const reverseEvent = async (eventId: string) => {
    const req = await idem(inGz(h.post('/api/reversals', caseWorker, { target: 'event', targetId: eventId, reason: 'logged against the wrong person' }))).expect(201);
    await idem(inGz(h.post(`/api/reversals/${req.body.id}/decision`, cm, { decision: 'approve' }))).expect(201);
    return idem(inGz(h.post(`/api/reversals/${req.body.id}/decision`, fin2, { decision: 'approve' }))).expect(201);
  };

  it('a Phase 2 revoke of the last wakalah at a zero balance closes the held account; a later spend reversal credits payout_due', async () => {
    const p = await person();
    const w = await wakalah(p);
    await eligible(p);
    await receipt(p, '100.00').expect(201);
    const ev = await heldSpend(p, '100.00').expect(201);
    expect(await account(p, 'held')).toEqual({ b: '0', closed: false });
    await phase2Revoke(caseWorker, w).expect(201);
    expect(await account(p, 'held')).toEqual({ b: '0', closed: true });

    await reverseEvent(ev.body.id);
    expect(await account(p, 'held')).toEqual({ b: '0', closed: true });
    expect(await account(p, 'payout_due')).toEqual({ b: '10000', closed: false });
    // ...which Finance can pay out.
    await payoutDue(fin1, { personId: p, currency: 'USD', method: 'cash', reason: 'returned after reversal' }).expect(201);
    expect(await account(p, 'payout_due')).toEqual({ b: '0', closed: false });
  });

  it('R25: a wakalah recorded while revoke-payout is closing the accounts waits for it, then reopens them', async () => {
    const p = await person();
    const w = await wakalah(p);
    await receipt(p, '20.00').expect(201);
    const ctx = { userId: fin1Id, countryIds: [gz], requestId: randomUUID() };
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    let revoked!: () => void;
    const revokedNow = new Promise<void>((r) => { revoked = r; });
    // Revoke-payout's steps in one transaction, paused after the revocation (the person's wakalah rows are locked).
    const payout = withTx(ctx, async (tx) => {
      await h.app.get(WakalahService).revokeIn(tx, ctx, gz, w, 'moved away', { refuseHeld: false });
      revoked();
      await gate;
      const m = Money.parse('20.00', 'USD');
      await h.app.get(LedgerService).post(tx, ctx, { kind: 'payout', personId: p, lines: [{ kind: 'held', money: m.negate() }, { kind: 'zakat_paid_out', money: m }] });
      await sql`select app.close_held_accounts(${p}::uuid)`.execute(tx);
    });
    await revokedNow;
    let recorded = false;
    const record = inGz(h.post(`/api/persons/${p}/wakalah`, caseWorker, { scopes: ['orphan'], consentMethod: 'signature', wordingVersion: 'v0.1', validFrom: '2026-01-01' }))
      .then((r) => { recorded = true; return r; });
    await new Promise((r) => setTimeout(r, 500));
    expect(recorded).toBe(false); // waits on the locked wakalah rows
    release();
    await payout;
    expect((await record).status).toBe(201);
    // The new wakalah committed after the close, so it reopened the accounts: an active wakalah never has closed accounts.
    expect(await account(p, 'held')).toEqual({ b: '0', closed: false });
    await receipt(p, '5.00').expect(201);
  });

  it('R25: concurrent receipts and revocations of the same person never fail with a server error', async () => {
    const p = await person();
    const ws = [await wakalah(p), await wakalah(p), await wakalah(p), await wakalah(p)];
    await receipt(p, '10.00').expect(201);
    const results = await Promise.all([
      ...Array.from({ length: 6 }, () => receipt(p, '1.00')),
      phase2Revoke(caseWorker, ws[0]!), phase2Revoke(caseWorker, ws[1]!), phase2Revoke(caseWorker, ws[2]!),
      ...Array.from({ length: 6 }, () => receipt(p, '1.00')),
    ]);
    expect(results.map((r) => r.status).filter((s) => s >= 500)).toEqual([]);
    expect(results.filter((r) => r.status === 201)).toHaveLength(15);
  });

  describe('payout-due', () => {
    it('pays out the whole payout_due balance; nothing left is 409 nothing_due; another person is 404 person_not_found', async () => {
      const p = await person();
      const w = await wakalah(p);
      await h.admin(`insert into zakat_assessments (country_id, person_id, answers, outcome, reasons, change_reason_kind) values ($1,$2,'{}'::jsonb,'eligible','{x}','intake')`, [gz, p]);
      const [a] = await h.admin<{ id: string }>(`select id from zakat_assessments where person_id = $1`, [p]);
      await h.admin(`insert into zakat_eligibility_determinations (country_id, person_id, status, valid_from, assessment_id) values ($1,$2,'eligible','2020-01-01',$3)`, [gz, p, a!.id]);
      await receipt(p, '100.00').expect(201);
      const ev = await idem(inGz(h.post('/api/assistance-events', fin1, {
        personId: p, collectedByPersonId: p, programId: oneOff, type: 'education', method: 'cash',
        money: { amount: '40.00', currency: 'USD' }, fund: 'zakat', fundingSource: 'held_trust', eventDate: '2026-11-10',
      }))).expect(201);
      await revokePayout(fin1, { wakalahId: w, reason: 'moved away', method: 'cash' }).expect(201);
      // Reversing the spend on the closed account credits payout_due (plan call 11).
      const req = await idem(inGz(h.post('/api/reversals', caseWorker, { target: 'event', targetId: ev.body.id, reason: 'logged against the wrong person' }))).expect(201);
      await idem(inGz(h.post(`/api/reversals/${req.body.id}/decision`, cm, { decision: 'approve' }))).expect(201);
      await idem(inGz(h.post(`/api/reversals/${req.body.id}/decision`, fin2, { decision: 'approve' }))).expect(201);
      expect(await account(p, 'payout_due')).toEqual({ b: '4000', closed: false });

      await payoutDue(caseWorker, { personId: p, currency: 'USD', method: 'cash', reason: 'returned after reversal' }).expect(403);
      const res = await payoutDue(fin1, { personId: p, currency: 'USD', method: 'mobile_wallet', reference: 'W-7', reason: 'returned after reversal' }).expect(201);
      expect(res.body).toMatchObject({ kind: 'payout', personId: p, balances: [{ currency: 'USD', held: '0.00', payoutDue: '0.00', closed: true }] });
      expect(byAccount(res.body.lines)).toEqual([
        { account: 'payout_due', currency: 'USD', amount: '-40.00' }, { account: 'zakat_paid_out', currency: 'USD', amount: '40.00' },
      ]);
      expect(JSON.parse(res.body.memo)).toEqual({ reason: 'returned after reversal', method: 'mobile_wallet', reference: 'W-7' });
      expect(await account(p, 'payout_due')).toEqual({ b: '0', closed: false });

      const none = await payoutDue(fin1, { personId: p, currency: 'USD', method: 'cash', reason: 'again' }).expect(409);
      expect(none.body).toEqual({
        error: 'nothing_due', currency: 'USD',
        message: 'This person has no USD waiting to be paid out, so there is nothing to pay. A payout-due balance appears only when a spend is reversed after their held account was closed.',
      });
      expect((await payoutDue(fin1, { personId: p, currency: 'ILS', method: 'cash', reason: 'x' }).expect(409)).body.error).toBe('nothing_due');
      const gone = await payoutDue(fin1, { personId: randomUUID(), currency: 'USD', method: 'cash', reason: 'x' }).expect(404);
      expect(gone.body).toMatchObject({ error: 'person_not_found', message: expect.stringMatching(/does not exist in the selected country/) });
      await payoutDue(fin1, { personId: p, currency: 'USD', method: 'cash' }).expect(422);
    });
  });
});
