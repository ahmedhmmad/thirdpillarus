import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { sql, type Kysely } from 'kysely';
import { Money, type CurrencyCode, type PayoutDueInput, type RevokePayoutInput } from '@bms/shared';
import type { DB } from '../../platform/db';
import { withTx, type RequestCtx } from '../../platform/tx';
import { WakalahService, type WakalahRow } from '../zakat/wakalah.service';
import { LedgerService, waitingHandovers, type BalanceView, type JournalView } from './ledger.service';
import { HeldHandoversWaiting, mapLedgerError } from './money.errors';

export interface RevokePayoutView {
  /** The revoked wakalah (Phase 2 columns revoked_at, revoked_by, revoke_reason). */
  wakalah: WakalahRow;
  /** One payout journal per currency that had a held balance; empty when another wakalah stays active. */
  payouts: JournalView[];
  /** True when this was the person's last active wakalah: every held account is now closed. */
  closed: boolean;
  /** The person's balances after the payouts. */
  balances: BalanceView[];
}

// ---- refusals: a stable `error` code, an English `message` saying why and what is needed, and the fields the web needs.
const personNotFound = () => new NotFoundException({
  error: 'person_not_found',
  message: 'This person does not exist in the selected country. Check the country you are working in.',
});
const nothingDue = (currency: CurrencyCode) => new ConflictException({
  error: 'nothing_due', currency,
  message: `This person has no ${currency} waiting to be paid out, so there is nothing to pay. `
    + 'A payout-due balance appears only when a spend is reversed after their held account was closed.',
});

/** Plan call 11: revoking a person's last wakalah pays out what is held for them; later reversals are paid out from payout_due. */
@Injectable()
export class PayoutService {
  constructor(
    @Inject(LedgerService) private readonly ledger: LedgerService,
    @Inject(WakalahService) private readonly wakalah: WakalahService,
  ) {}

  /**
   * One transaction: revoke the wakalah; when no other wakalah of the person is in force today, post one payout journal
   * per currency with a held balance (held -X / zakat_paid_out +X) and close the held accounts. Otherwise only revoke.
   * Refused while offline handovers paid from this balance wait for their decision: the family already has that money, and
   * a closed account could never pay for them.
   */
  async revokeAndPayOut(ctx: RequestCtx, countryId: string, input: RevokePayoutInput): Promise<RevokePayoutView> {
    return this.inTx(ctx, async (tx) => {
      const { row, othersActive } = await this.wakalah.revokeIn(tx, ctx, countryId, input.wakalahId, input.reason, { refuseHeld: false });
      const personId = row.personId;
      if (othersActive) return { wakalah: row, payouts: [], closed: false, balances: await this.ledger.balances(tx, personId) };

      const held = await sql<{ id: string }>`select id from ledger_accounts where person_id = ${personId}::uuid and kind = 'held' order by id`.execute(tx);
      if (held.rows.length) await sql`select app.lock_ledger_accounts(${held.rows.map((a) => a.id)}::uuid[])`.execute(tx);
      const waiting = await waitingHandovers(tx, personId);
      if (waiting.count > 0) throw new HeldHandoversWaiting(waiting.count);
      const open = await sql<{ currency: CurrencyCode; balance: string }>`
        select trim(currency) as currency, balance_minor::text as balance from ledger_accounts
        where person_id = ${personId}::uuid and kind = 'held' and balance_minor > 0 order by currency`.execute(tx);
      const memo = JSON.stringify({ reason: input.reason, method: input.method, ...(input.reference ? { reference: input.reference } : {}), wakalahId: row.id });
      const payouts: JournalView[] = [];
      for (const a of open.rows) {
        const money = Money.fromMinor(BigInt(a.balance), a.currency);
        const { journalId } = await this.ledger.post(tx, ctx, {
          kind: 'payout', personId, memo, lines: [{ kind: 'held', money: money.negate() }, { kind: 'zakat_paid_out', money }],
        });
        payouts.push(await this.ledger.view(tx, journalId));
      }
      await sql`select app.close_held_accounts(${personId}::uuid)`.execute(tx);
      return { wakalah: row, payouts, closed: true, balances: await this.ledger.balances(tx, personId) };
    });
  }

  /** Pays out the person's whole payout_due balance in one currency: payout_due -X / zakat_paid_out +X. */
  async payOutDue(ctx: RequestCtx, countryId: string, input: PayoutDueInput): Promise<JournalView> {
    return this.inTx(ctx, async (tx) => {
      const p = await sql`select 1 from persons where id = ${input.personId}::uuid and country_id = ${countryId}::uuid`.execute(tx);
      if (!p.rows[0]) throw personNotFound();
      const acc = await sql<{ id: string }>`
        select id from ledger_accounts where person_id = ${input.personId}::uuid and kind = 'payout_due' and currency = ${input.currency}::char(3)`.execute(tx);
      const id = acc.rows[0]?.id;
      if (!id) throw nothingDue(input.currency);
      await sql`select app.lock_ledger_accounts(${[id]}::uuid[])`.execute(tx);
      const b = await sql<{ balance: string }>`select balance_minor::text as balance from ledger_accounts where id = ${id}::uuid`.execute(tx);
      const money = Money.fromMinor(BigInt(b.rows[0]!.balance), input.currency);
      if (!money.isPositive()) throw nothingDue(input.currency);
      const { journalId } = await this.ledger.post(tx, ctx, {
        kind: 'payout', personId: input.personId,
        memo: JSON.stringify({ reason: input.reason, method: input.method, ...(input.reference ? { reference: input.reference } : {}) }),
        lines: [{ kind: 'payout_due', money: money.negate() }, { kind: 'zakat_paid_out', money }],
      });
      return this.ledger.view(tx, journalId);
    });
  }

  private async inTx<T>(ctx: RequestCtx, fn: (tx: Kysely<DB>) => Promise<T>): Promise<T> {
    try {
      return await withTx(ctx, fn);
    } catch (e) {
      throw mapLedgerError(e);
    }
  }
}
