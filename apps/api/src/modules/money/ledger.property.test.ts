import { randomUUID } from 'node:crypto';
import { ConflictException } from '@nestjs/common';
import fc from 'fast-check';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Money, type CurrencyCode } from '@bms/shared';
import { startHarness } from '../../../test/harness';
import { withTx, type RequestCtx } from '../../platform/tx';
import { LedgerService } from './ledger.service';
import { ReversalService } from './reversal.service';

type H = Awaited<ReturnType<typeof startHarness>>;
type Op =
  | { op: 'receipt'; currency: CurrencyCode; minor: number }
  | { op: 'spend'; currency: CurrencyCode; minor: number }
  | { op: 'reverse'; pick: number };
type Posted = { id: string; kind: 'receipt' | 'spend'; currency: CurrencyCode; heldDelta: bigint; reversed: boolean };

const CURRENCIES: CurrencyCode[] = ['ILS', 'JOD'];

/**
 * Any sequence of receipts, spends and reversals of earlier journals keeps every journal balanced per currency and every
 * held balance equal to the sum of its entries and >= 0; reversing everything returns every balance to zero.
 * Reversals go through ReversalService: a request, then a second Finance user's approval, which posts each line of the
 * journal read back and negated (the database refuses a reversal journal without an approved request).
 */
describe('ledger property', () => {
  let h: H;
  let gz: string;
  let ctx: RequestCtx;
  let approver: RequestCtx;
  let ledger: LedgerService;
  let reversals: ReversalService;

  beforeAll(async () => {
    h = await startHarness();
    gz = h.country('GZ');
    const u = await h.newUser([[gz, 'finance']]);
    ctx = { userId: u.id, countryIds: [gz], requestId: 'prop' };
    approver = { userId: (await h.newUser([[gz, 'finance']])).id, countryIds: [gz], requestId: 'prop' };
    ledger = h.app.get(LedgerService);
    reversals = h.app.get(ReversalService);
  });
  afterAll(() => h?.stop());

  async function person(): Promise<string> {
    const [p] = await h.admin<{ id: string }>(
      `with hh as (insert into households (country_id, status, family_type, intake_source, preferred_language) values ($1,'active','single_mother','staff','ar') returning id)
       insert into persons (country_id, household_id, role_in_household, name_en, dob, gender) select $1, hh.id, 'head', $2, '1985-01-01', 'female' from hh returning id`,
      [gz, `P-${randomUUID().slice(0, 8)}`]);
    return p!.id;
  }

  /** Posts one journal in its own transaction; a 409 insufficient_balance is returned as null. */
  async function post(personId: string, j: Parameters<LedgerService['post']>[2]): Promise<string | null> {
    try {
      return (await withTx({ ...ctx, requestId: randomUUID() }, (tx) => ledger.post(tx, ctx, { ...j, personId }))).journalId;
    } catch (e) {
      if (e instanceof ConflictException && (e.getResponse() as { error: string }).error === 'insufficient_balance') return null;
      throw e;
    }
  }

  const lines = (currency: CurrencyCode, heldDelta: bigint) => [
    { kind: 'held' as const, money: Money.fromMinor(heldDelta, currency) },
    { kind: (heldDelta > 0n ? 'zakat_received' : 'zakat_paid_out') as 'zakat_received' | 'zakat_paid_out', money: Money.fromMinor(-heldDelta, currency) },
  ];

  /**
   * Reverses through a reversal request: the poster requests it, a second Finance user approves (nobody approves their
   * own entry), and the approval posts it. A refused approval (spent receipt, overdraft) leaves the request open and
   * returns null; the next attempt on that journal reuses it.
   */
  const openRequest = new Map<string, string>();
  async function reverse(_personId: string, j: Posted): Promise<string | null> {
    let id = openRequest.get(j.id);
    if (!id) {
      id = (await reversals.request({ ...ctx, requestId: randomUUID() }, gz, { target: 'journal', targetId: j.id, reason: 'property test reversal' })).id;
      openRequest.set(j.id, id);
    }
    try {
      const done = await reversals.decide({ ...approver, requestId: randomUUID() }, gz, id, { decision: 'approve' }, { manager: false, finance: true });
      openRequest.delete(j.id);
      expect(done.status).toBe('done');
      return done.reversalJournalId;
    } catch (e) {
      if (e instanceof ConflictException && ['insufficient_balance', 'receipt_spent'].includes((e.getResponse() as { error: string }).error)) return null;
      throw e;
    }
  }

  async function checkInvariants(personId: string, model: Map<CurrencyCode, bigint>) {
    const unbalanced = await h.admin(
      `select e.journal_id, e.currency from ledger_entries e join ledger_journals j on j.id = e.journal_id
        where j.person_id = $1 group by e.journal_id, e.currency having sum(e.amount_minor) <> 0`, [personId]);
    expect(unbalanced).toEqual([]);
    const accounts = await h.admin<{ currency: CurrencyCode; balance: string; sum: string }>(
      `select trim(a.currency) as currency, a.balance_minor::text as balance, coalesce(sum(e.amount_minor), 0)::text as sum
         from ledger_accounts a left join ledger_entries e on e.account_id = a.id
        where a.person_id = $1 and a.kind = 'held' group by a.id`, [personId]);
    for (const a of accounts) {
      expect(a.balance).toBe(a.sum);
      expect(BigInt(a.balance) >= 0n).toBe(true);
      expect(BigInt(a.balance)).toBe(model.get(a.currency) ?? 0n);
    }
  }

  const opArb: fc.Arbitrary<Op> = fc.oneof(
    fc.record({ op: fc.constant('receipt' as const), currency: fc.constantFrom(...CURRENCIES), minor: fc.integer({ min: 1, max: 50_000 }) }),
    fc.record({ op: fc.constant('spend' as const), currency: fc.constantFrom(...CURRENCIES), minor: fc.integer({ min: 1, max: 50_000 }) }),
    fc.record({ op: fc.constant('reverse' as const), pick: fc.nat() }),
  );

  it('keeps journals balanced and balances equal to their entries, never negative; reversing everything returns to zero', async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(opArb, { minLength: 1, maxLength: 8 }), async (ops) => {
        const personId = await person();
        const model = new Map<CurrencyCode, bigint>();
        const posted: Posted[] = [];
        const bal = (c: CurrencyCode) => model.get(c) ?? 0n;

        for (const o of ops) {
          if (o.op === 'receipt' || o.op === 'spend') {
            const delta = o.op === 'receipt' ? BigInt(o.minor) : -BigInt(o.minor);
            const id = await post(personId, { kind: o.op, personId, ...(o.op === 'receipt' ? { donorRef: 'D-1' } : {}), lines: lines(o.currency, delta) });
            const fits = bal(o.currency) + delta >= 0n;
            expect(id !== null).toBe(fits);
            if (id) {
              model.set(o.currency, bal(o.currency) + delta);
              posted.push({ id, kind: o.op, currency: o.currency, heldDelta: delta, reversed: false });
            }
          } else {
            const open = posted.filter((p) => !p.reversed);
            if (open.length === 0) continue;
            const j = open[o.pick % open.length]!;
            const id = await reverse(personId, j);
            const fits = bal(j.currency) - j.heldDelta >= 0n;
            expect(id !== null).toBe(fits);
            if (id) {
              model.set(j.currency, bal(j.currency) - j.heldDelta);
              j.reversed = true;
            }
          }
          await checkInvariants(personId, model);
        }

        // Reverse everything still standing: spends first (they only add to held), then receipts.
        for (const j of [...posted.filter((p) => p.kind === 'spend'), ...posted.filter((p) => p.kind === 'receipt')]) {
          if (j.reversed) continue;
          expect(await reverse(personId, j)).not.toBeNull();
          model.set(j.currency, bal(j.currency) - j.heldDelta);
          j.reversed = true;
        }
        await checkInvariants(personId, model);
        const left = await h.admin(`select 1 from ledger_accounts where person_id = $1 and balance_minor <> 0`, [personId]);
        expect(left).toEqual([]);
      }),
      { numRuns: 200 },
    );
  }, 900_000);
});
