import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'kysely';
import { Money } from '@bms/shared';
import { startHarness, type Session } from '../../../test/harness';
import { findUnguardedRoutes, listRoutes } from '../../platform/routes';
import { withTx } from '../../platform/tx';
import { LedgerService } from './ledger.service';
import { mapReversalError } from './reversal.service';

type H = Awaited<ReturnType<typeof startHarness>>;

describe('reversals', () => {
  let h: H;
  let gz: string;
  let eg: string;
  let caseWorker: Session;
  let cm1: Session;
  let cm1Id: string;
  let cm2: Session;
  let fin1: Session;
  let fin1Id: string;
  let fin2: Session;
  let egCm: Session;
  let oneOff: string;
  const inGz = <T extends { set(k: string, v: string): T }>(r: T) => r.set('x-country-id', gz);
  const idem = <T extends { set(k: string, v: string): T }>(r: T, key: string = randomUUID()) => r.set('Idempotency-Key', key);
  const log = (s: Session, body: object) => idem(inGz(h.post('/api/assistance-events', s, body)));
  const requestReversal = (s: Session, target: 'event' | 'journal', targetId: string, key?: string) =>
    idem(inGz(h.post('/api/reversals', s, { target, targetId, reason: 'logged against the wrong person' })), key);
  const decide = (s: Session, id: string, decision: 'approve' | 'reject' = 'approve', comment?: string) =>
    idem(inGz(h.post(`/api/reversals/${id}/decision`, s, { decision, ...(comment ? { comment } : {}) })));

  async function household(): Promise<string> {
    const [hh] = await h.admin<{ id: string }>(
      `insert into households (country_id, status, family_type, intake_source, preferred_language) values ($1,'active','single_mother','staff','ar') returning id`, [gz]);
    const [p] = await h.admin<{ id: string }>(
      `insert into persons (country_id, household_id, role_in_household, name_en, dob, gender) values ($1,$2,'head',$3,'2015-01-01','female') returning id`,
      [gz, hh!.id, `P-${randomUUID().slice(0, 6)}`]);
    return p!.id;
  }
  /** A person eligible for zakat with an orphan wakalah and `usd` received in trust (posted by fin1). */
  async function heldPerson(usd = '100.00'): Promise<{ head: string; receiptId: string }> {
    const head = await household();
    const [a] = await h.admin<{ id: string }>(
      `insert into zakat_assessments (country_id, person_id, answers, outcome, reasons, change_reason_kind) values ($1,$2,'{}'::jsonb,'eligible','{x}','intake') returning id`, [gz, head]);
    await h.admin(`insert into zakat_eligibility_determinations (country_id, person_id, status, valid_from, assessment_id) values ($1,$2,'eligible','2020-01-01',$3)`, [gz, head, a!.id]);
    await h.admin(
      `insert into wakalah_authorizations (country_id, person_id, signed_by_person_id, scopes, wording_version, consent_method, staff_user_id, valid_from)
       values ($1,$2,$2,array['orphan'],'v1','signature',gen_random_uuid(),'2020-01-01')`, [gz, head]);
    const r = await idem(inGz(h.post('/api/ledger/receipts', fin1, {
      personId: head, money: { amount: usd, currency: 'USD' }, donorRef: 'D-2214', receivedOn: '2026-11-01', scope: 'orphan',
    }))).expect(201);
    return { head, receiptId: r.body.id };
  }
  const poolEvent = (personId: string, o: object = {}) => ({
    personId, collectedByPersonId: personId, programId: oneOff, type: 'food_parcel', method: 'cash',
    money: { amount: '555.00', currency: 'ILS' }, fund: 'sadaqah', fundingSource: 'pool', eventDate: '2026-11-12', ...o,
  });
  const heldSpend = (personId: string, amount = '60.00') => ({
    personId, collectedByPersonId: personId, programId: oneOff, type: 'education', method: 'cash',
    money: { amount, currency: 'USD' }, fund: 'zakat', fundingSource: 'held_trust', eventDate: '2026-11-10',
  });
  const balance = async (personId: string, kind: 'held' | 'payout_due') =>
    (await h.admin<{ b: string }>(`select balance_minor::text as b from ledger_accounts where person_id = $1 and kind = $2 and currency = 'USD'`, [personId, kind]))[0]?.b;
  const usdTotal = async (personId: string) =>
    (await h.admin<{ t: string }>(`select coalesce(sum(usd_amount_minor), 0)::text as t from assistance_events where person_id = $1`, [personId]))[0]!.t;

  beforeAll(async () => {
    h = await startHarness();
    gz = h.country('GZ');
    eg = h.country('EG');
    caseWorker = await h.login(await h.newUser([[gz, 'case_worker']]));
    const c1 = await h.newUser([[gz, 'country_manager']]);
    cm1Id = c1.id;
    cm1 = await h.login(c1);
    cm2 = await h.login(await h.newUser([[gz, 'country_manager']]));
    const f1 = await h.newUser([[gz, 'finance']]);
    fin1Id = f1.id;
    fin1 = await h.login(f1);
    fin2 = await h.login(await h.newUser([[gz, 'finance']]));
    egCm = await h.login(await h.newUser([[eg, 'country_manager']]));
    const [p] = await h.admin<{ id: string }>(`insert into programs (code, name_ar, name_en, one_off) values ('REV1','r','r',true) returning id`);
    oneOff = p!.id;
    await h.admin(`insert into program_countries (program_id, country_id) values ($1,$2)`, [oneOff, gz]);
    await h.admin(`insert into rates (rate_date, currency, usd_per_unit, source, status) values ('2026-11-10','ILS',0.2702702703,'manual','confirmed')`);
  });
  afterAll(() => h?.stop());

  it('every route of the real AppModule is guarded', () => {
    expect(findUnguardedRoutes(listRoutes(h.app))).toEqual([]);
  });

  describe('pool event (Country Manager approves)', () => {
    it('a CM who did not log it approves: the original is reversed, a -555.00 ILS / -150.00 USD reversal exists, the USD total is back', async () => {
      const person = await household();
      const ev = await log(caseWorker, poolEvent(person)).expect(201);
      expect(ev.body).toMatchObject({ amount: '555.00', usdAmount: '150.00' });
      expect(await usdTotal(person)).toBe('15000');

      const req = await requestReversal(caseWorker, 'event', ev.body.id).expect(201);
      expect(req.body).toMatchObject({
        status: 'open', target: 'event', targetId: ev.body.id, needs: ['country_manager'], waitingFor: ['country_manager'],
        original: { kind: 'event', fundingSource: 'pool', amount: '555.00', currency: 'ILS', usdAmount: '150.00', date: '2026-11-12', person: { id: person } },
        approvals: { manager: null, finance: null }, rejected: null, reversalEventId: null,
      });

      const done = await decide(cm1, req.body.id).expect(201);
      expect(done.body).toMatchObject({ status: 'done', waitingFor: [], approvals: { manager: { by: expect.any(String) }, finance: null } });
      const [orig] = await h.admin<{ status: string }>(`select status from assistance_events where id = $1`, [ev.body.id]);
      expect(orig!.status).toBe('reversed');
      const [rev] = await h.admin<{ id: string; amount_minor: string; currency: string; usd_amount_minor: string; status: string; flag_pending_rate: boolean }>(
        `select id, amount_minor::text, trim(currency) as currency, usd_amount_minor::text, status, flag_pending_rate from assistance_events where reverses_event_id = $1`, [ev.body.id]);
      expect(rev).toMatchObject({ amount_minor: '-55500', currency: 'ILS', usd_amount_minor: '-15000', status: 'recorded', flag_pending_rate: false });
      expect(Money.fromMinor(-55500n, 'ILS').toString()).toBe('-555.00');
      expect(done.body.reversalEventId).toBe(rev!.id);
      expect(await usdTotal(person)).toBe('0');
    });

    it('the CM who logged the event is 403 own_entry, with a plain reason', async () => {
      const person = await household();
      const ev = await log(cm2, poolEvent(person)).expect(201);
      const req = await requestReversal(cm2, 'event', ev.body.id).expect(201);
      const res = await decide(cm2, req.body.id).expect(403);
      expect(res.body).toMatchObject({ error: 'own_entry', createdKind: 'event', approverRole: 'country_manager' });
      expect(res.body.message).toContain("You created this event, so you can't approve or reject its reversal. Another Country Manager must decide it.");
      // the requester who did not create it may approve
      await decide(cm1, req.body.id).expect(201);
    });

    it('Finance on a pool-event reversal is told it waits for a Country Manager', async () => {
      const person = await household();
      const ev = await log(caseWorker, poolEvent(person)).expect(201);
      const req = await requestReversal(fin1, 'event', ev.body.id).expect(201);
      const res = await decide(fin2, req.body.id).expect(403);
      expect(res.body).toMatchObject({ error: 'waiting_for_other_side', missingRole: 'country_manager', yourSide: 'finance', yourSideState: 'not_needed' });
      expect(res.body.message).toBe('This reversal is waiting for a Country Manager approval. Finance approval is not needed for aid paid from the general fund.');
    });

    it('a rejection needs a comment and closes the request; a closed request is 409 reversal_closed', async () => {
      const person = await household();
      const ev = await log(caseWorker, poolEvent(person)).expect(201);
      const req = await requestReversal(caseWorker, 'event', ev.body.id).expect(201);
      expect((await decide(cm1, req.body.id, 'reject').expect(422)).body).toMatchObject({ error: 'validation_failed' });
      const rej = await decide(cm1, req.body.id, 'reject', 'the event is right').expect(201);
      expect(rej.body).toMatchObject({ status: 'rejected', rejected: { comment: 'the event is right' }, waitingFor: [] });
      const again = await decide(cm2, req.body.id).expect(409);
      expect(again.body).toMatchObject({ error: 'reversal_closed', status: 'rejected' });
      expect(again.body.message).toMatch(/already rejected/);
      const [orig] = await h.admin<{ status: string }>(`select status from assistance_events where id = $1`, [ev.body.id]);
      expect(orig!.status).toBe('recorded');
    });

    it('a second open request on the same target is 409 reversal_open; reversing a reversal event is 422 not_reversible', async () => {
      const person = await household();
      const ev = await log(caseWorker, poolEvent(person)).expect(201);
      const first = await requestReversal(caseWorker, 'event', ev.body.id).expect(201);
      const dup = await requestReversal(cm1, 'event', ev.body.id).expect(409);
      expect(dup.body).toMatchObject({ error: 'reversal_open', openRequestId: first.body.id });
      expect(dup.body.message).toMatch(/Approve or reject that request/);
      const done = await decide(cm1, first.body.id).expect(201);
      const nr = await requestReversal(cm1, 'event', done.body.reversalEventId).expect(422);
      expect(nr.body).toMatchObject({ error: 'not_reversible', targetKind: 'event' });
      expect(nr.body.message).toMatch(/itself a reversal/);
      expect((await requestReversal(cm1, 'event', ev.body.id).expect(422)).body).toMatchObject({ error: 'already_reversed' });
    });

    it('the same Idempotency-Key gives one request', async () => {
      const person = await household();
      const ev = await log(caseWorker, poolEvent(person)).expect(201);
      const key = randomUUID();
      const a = await requestReversal(caseWorker, 'event', ev.body.id, key).expect(201);
      const b = await requestReversal(caseWorker, 'event', ev.body.id, key).expect(201);
      expect(b.body.id).toBe(a.body.id);
    });
  });

  describe('held-trust event (Country Manager and Finance)', () => {
    it('stays open after the CM approves, refuses the same person and the creator, and posts after Finance approves', async () => {
      const { head } = await heldPerson();
      const ev = await log(fin1, heldSpend(head)).expect(201);
      expect(await balance(head, 'held')).toBe('4000');
      const req = await requestReversal(caseWorker, 'event', ev.body.id).expect(201);
      expect(req.body).toMatchObject({ needs: ['country_manager', 'finance'], waitingFor: ['country_manager', 'finance'] });

      const one = await decide(cm1, req.body.id).expect(201);
      expect(one.body).toMatchObject({ status: 'open', waitingFor: ['finance'] });
      expect(await balance(head, 'held')).toBe('4000');

      const same = await decide(cm1, req.body.id).expect(403);
      expect(same.body).toMatchObject({ error: 'same_approver', approvedSide: 'manager', missingRole: 'finance' });
      expect(same.body.message).toBe('This reversal needs both a Country Manager and a Finance approval, from two different people. '
        + 'You already approved it as Country Manager; another person with Finance access must approve the other side.');

      const own = await decide(fin1, req.body.id).expect(403);
      expect(own.body).toMatchObject({ error: 'own_entry', createdKind: 'event', approverRole: 'finance' });
      expect(own.body.message).toMatch(/^You created this event, so you can't approve or reject its reversal\. Another Finance user must decide it\.$/);

      const cmAgain = await decide(cm2, req.body.id).expect(403);
      expect(cmAgain.body).toMatchObject({ error: 'waiting_for_other_side', missingRole: 'finance', yourSideState: 'already_approved' });

      const done = await decide(fin2, req.body.id).expect(201);
      expect(done.body).toMatchObject({ status: 'done', waitingFor: [], reversalEventId: expect.any(String), reversalJournalId: expect.any(String) });
      expect(await balance(head, 'held')).toBe('10000');
      const [j] = await h.admin<{ kind: string; reverses_journal_id: string }>(`select kind, reverses_journal_id from ledger_journals where id = $1`, [done.body.reversalJournalId]);
      expect(j).toEqual({ kind: 'reversal', reverses_journal_id: ev.body.journalId });
      const [orig] = await h.admin<{ status: string }>(`select status from assistance_events where id = $1`, [ev.body.id]);
      expect(orig!.status).toBe('reversed');
    });

    it('a journal that pays for an event is 422 use_event', async () => {
      const { head } = await heldPerson();
      const ev = await log(fin1, heldSpend(head)).expect(201);
      const res = await requestReversal(fin2, 'journal', ev.body.journalId).expect(422);
      expect(res.body).toMatchObject({ error: 'use_event', eventId: ev.body.id });
      expect(res.body.message).toMatch(/Request a reversal of that event instead/);
    });

    it('reversing a spend after the held account was closed credits payout_due (call 11)', async () => {
      const { head } = await heldPerson();
      const ev = await log(fin1, heldSpend(head, '40.00')).expect(201);
      // pay out the remaining 60.00 and close the account (what Task 8's revoke-and-pay-out does)
      const ledger = h.app.get(LedgerService);
      const ctx = { userId: fin1Id, countryIds: [gz], requestId: randomUUID() };
      await withTx(ctx, async (tx) => {
        const m = Money.parse('60.00', 'USD');
        await ledger.post(tx, ctx, { kind: 'payout', personId: head, lines: [{ kind: 'held', money: m.negate() }, { kind: 'zakat_paid_out', money: m }] });
        await sql`select app.close_held_accounts(${head}::uuid)`.execute(tx);
      });
      expect(await balance(head, 'held')).toBe('0');

      const req = await requestReversal(caseWorker, 'event', ev.body.id).expect(201);
      await decide(cm1, req.body.id).expect(201);
      const done = await decide(fin2, req.body.id).expect(201);
      expect(done.body.status).toBe('done');
      expect(await balance(head, 'held')).toBe('0');
      expect(await balance(head, 'payout_due')).toBe('4000');
    });
  });

  describe('journal without an event (Finance approves)', () => {
    it('a receipt reversal after part of it was spent is 409 receipt_spent and writes nothing', async () => {
      const { head, receiptId } = await heldPerson('100.00');
      await log(fin1, heldSpend(head, '30.00')).expect(201);
      const req = await requestReversal(cm1, 'journal', receiptId).expect(201);
      expect(req.body).toMatchObject({ needs: ['finance'], original: { kind: 'receipt', amount: '100.00', currency: 'USD' } });
      // the CM has no side here
      expect((await decide(cm2, req.body.id).expect(403)).body).toMatchObject({ error: 'waiting_for_other_side', missingRole: 'finance', yourSideState: 'not_needed' });
      // fin1 posted the receipt
      expect((await decide(fin1, req.body.id).expect(403)).body).toMatchObject({ error: 'own_entry', createdKind: 'journal', approverRole: 'finance' });
      const res = await decide(fin2, req.body.id).expect(409);
      expect(res.body).toMatchObject({ error: 'receipt_spent', journalKind: 'receipt' });
      expect(res.body.message).toBe('Part of this receipt has already been spent. Reverse those spends first, then reverse the receipt.');
      expect(await balance(head, 'held')).toBe('7000');
      const [r] = await h.admin<{ status: string; finance_approved_by: string | null }>(`select status, finance_approved_by from reversal_requests where id = $1`, [req.body.id]);
      expect(r).toEqual({ status: 'open', finance_approved_by: null });
      expect(await h.admin(`select 1 from ledger_journals where reverses_journal_id = $1`, [receiptId])).toEqual([]);
    });

    it('an unspent receipt reverses with one Finance approval', async () => {
      const { head, receiptId } = await heldPerson('25.00');
      const req = await requestReversal(fin1, 'journal', receiptId).expect(201);
      const done = await decide(fin2, req.body.id).expect(201);
      expect(done.body).toMatchObject({ status: 'done', reversalEventId: null, reversalJournalId: expect.any(String) });
      expect(await balance(head, 'held')).toBe('0');
      expect((await requestReversal(fin1, 'journal', done.body.reversalJournalId).expect(422)).body).toMatchObject({ error: 'not_reversible', targetKind: 'journal' });
    });
  });

  describe('refusals carry a code, a plain message and fields (R19)', () => {
    it('a receipt whose held account was closed is 409 account_closed with the reason', async () => {
      const { head, receiptId } = await heldPerson('50.00');
      const ctx = { userId: fin1Id, countryIds: [gz], requestId: randomUUID() };
      await withTx(ctx, async (tx) => {
        const m = Money.parse('50.00', 'USD');
        await h.app.get(LedgerService).post(tx, ctx, { kind: 'payout', personId: head, lines: [{ kind: 'held', money: m.negate() }, { kind: 'zakat_paid_out', money: m }] });
        await sql`select app.close_held_accounts(${head}::uuid)`.execute(tx);
      });
      const req = await requestReversal(cm1, 'journal', receiptId).expect(201);
      const res = await decide(fin2, req.body.id).expect(409);
      expect(res.body).toMatchObject({ error: 'account_closed', journalKind: 'receipt', reason: 'held_account_closed' });
      expect(res.body.message).toMatch(/^This person's held-zakat account was closed when their last wakalah was revoked/);
      expect(await h.admin(`select 1 from ledger_journals where reverses_journal_id = $1`, [receiptId])).toEqual([]);
    });

    it('unknown targets and requests are 404 with a stable code', async () => {
      const id = randomUUID();
      expect((await requestReversal(cm1, 'event', id).expect(404)).body).toMatchObject({ error: 'event_not_found', message: expect.stringMatching(/does not exist/) });
      expect((await requestReversal(fin1, 'journal', id).expect(404)).body).toMatchObject({ error: 'journal_not_found' });
      expect((await decide(cm1, id).expect(404)).body).toMatchObject({ error: 'reversal_not_found', message: expect.stringMatching(/does not exist/) });
    });

    it('the database refusals (the race fallback) map to the same codes and fields as the pre-checks', async () => {
      const { head } = await heldPerson();
      const ev = await log(fin1, heldSpend(head)).expect(201);
      const req = await requestReversal(caseWorker, 'event', ev.body.id).expect(201);
      await decide(cm1, req.body.id).expect(201);
      const dbDecide = async (userId: string, side: string) => {
        try {
          await withTx({ userId, countryIds: [gz], requestId: randomUUID() }, (tx) =>
            sql`select app.decide_reversal(${req.body.id}::uuid, ${side}, 'approve', null)`.execute(tx));
        } catch (e) {
          return (mapReversalError(e) as { getResponse(): Record<string, unknown> }).getResponse();
        }
        throw new Error('expected a refusal');
      };
      // the creator (fin1) on the finance side
      expect(await dbDecide(fin1Id, 'finance')).toMatchObject({ error: 'own_entry', createdKind: 'event', approverRole: 'finance', message: expect.stringMatching(/^You created this event/) });
      // cm1 approved the manager side; trying the finance side
      expect(await dbDecide(cm1Id, 'finance')).toMatchObject({ error: 'same_approver', approvedSide: 'manager', missingRole: 'finance', message: expect.stringMatching(/from two different people/) });
      // another manager on the already-approved manager side
      const cm3 = await h.newUser([[gz, 'country_manager']]);
      expect(await dbDecide(cm3.id, 'manager')).toMatchObject({
        error: 'waiting_for_other_side', missingRole: 'finance', yourSide: 'manager', yourSideState: 'already_approved',
        message: 'This reversal is waiting for a Finance approval. The Country Manager approval has already been given by another person.',
      });
    });
  });

  describe('list', () => {
    it('lists open requests oldest first with keyset paging, scoped to the country', async () => {
      const p1 = await household();
      const p2 = await household();
      const e1 = await log(caseWorker, poolEvent(p1)).expect(201);
      const e2 = await log(caseWorker, poolEvent(p2)).expect(201);
      const r1 = await requestReversal(caseWorker, 'event', e1.body.id).expect(201);
      const r2 = await requestReversal(caseWorker, 'event', e2.body.id).expect(201);
      const all: string[] = [];
      let cursor: string | null = null;
      do {
        const q: string = cursor ? `&cursor=${cursor}` : '';
        const page = await inGz(h.get(`/api/reversals?status=open&limit=1${q}`, caseWorker)).expect(200);
        expect(page.body.items.length).toBeLessThanOrEqual(1);
        all.push(...page.body.items.map((i: { id: string }) => i.id));
        cursor = page.body.nextCursor;
      } while (cursor);
      expect(all.indexOf(r1.body.id)).toBeGreaterThanOrEqual(0);
      expect(all.indexOf(r2.body.id)).toBe(all.indexOf(r1.body.id) + 1);
      const first = await inGz(h.get('/api/reversals', cm1)).expect(200);
      const item = first.body.items.find((i: { id: string }) => i.id === r1.body.id);
      expect(item).toMatchObject({ requestedBy: expect.any(String), waitingFor: ['country_manager'], original: { amount: '555.00', currency: 'ILS', person: { id: p1 } } });
      const egPage = await h.get('/api/reversals', egCm).set('x-country-id', eg).expect(200);
      expect(egPage.body.items).toEqual([]);
      expect((await inGz(h.get('/api/reversals?status=bogus', cm1)).expect(422)).body).toMatchObject({ error: 'validation_failed' });
    });
  });
});
