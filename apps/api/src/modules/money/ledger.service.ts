import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import Decimal from 'decimal.js';
import { sql, type Kysely } from 'kysely';
import {
  CURRENCY_DIGITS, Money, type ConversionInput, type CurrencyCode, type JournalKind, type OpeningBalanceInput, type ReceiptInput,
  type WakalahScope,
} from '@bms/shared';
import type { DB } from '../../platform/db';
import { withTx, type RequestCtx } from '../../platform/tx';
import { RatesService } from '../rates/rates.service';
import { HeldHandoversWaiting, MoneyCheckError, mapLedgerError } from './money.errors';

/** Plan call 9: person kinds (cached balance, never negative) and organization kinds (per country and currency). */
export type AccountKind = 'held' | 'payout_due' | 'zakat_received' | 'zakat_paid_out' | 'fx';
const PERSON_KINDS: ReadonlySet<AccountKind> = new Set(['held', 'payout_due']);

/** One journal line. A person kind's account belongs to `personId`, by default the journal's person. */
export type Line = { kind: AccountKind; personId?: string; money: Money };

export interface PostInput {
  kind: JournalKind;
  personId: string;
  lines: Line[];
  eventId?: string;
  reversesJournalId?: string;
  donorRef?: string;
  sourceRef?: string;
  scope?: WakalahScope;
  rateId?: string;
  memo?: string;
}

/** Amounts here are decimal strings in the currency's digits (Money.toString), e.g. "576.00", "1250.500". */
export interface BalanceView {
  currency: CurrencyCode;
  /** Decimal string (e.g. "576.00"), not minor units. */
  held: string;
  /** Decimal string. */
  payoutDue: string;
  /** The held account is closed (plan call 11). */
  closed: boolean;
}

export interface JournalView {
  id: string;
  kind: JournalKind;
  personId: string;
  eventId: string | null;
  reversesJournalId: string | null;
  donorRef: string | null;
  sourceRef: string | null;
  scope: WakalahScope | null;
  rateId: string | null;
  /** JSON text with the journal's details (receipt: receivedOn and note; opening balance: asOf; conversion: reason and both rates). */
  memo: string | null;
  createdBy: string;
  createdAt: string;
  lines: Array<{ account: AccountKind; currency: CurrencyCode; amount: string }>;
  /** The person's balances after the posting. */
  balances: BalanceView[];
}

/** A person account row as balances() reads it (ordered by currency). */
export interface AccountBalanceRow { person_id: string; currency: CurrencyCode; kind: 'held' | 'payout_due'; balance: string; closed: boolean }

/** One person's account rows, ordered by currency, as one BalanceView per currency. */
export function toBalances(rows: AccountBalanceRow[]): BalanceView[] {
  const out = new Map<CurrencyCode, BalanceView>();
  for (const a of rows) {
    const zero = Money.fromMinor(0n, a.currency).toString();
    const b = out.get(a.currency) ?? { currency: a.currency, held: zero, payoutDue: zero, closed: false };
    const amount = Money.fromMinor(BigInt(a.balance), a.currency).toString();
    if (a.kind === 'held') {
      b.held = amount;
      b.closed = a.closed;
    } else {
      b.payoutDue = amount;
    }
    out.set(a.currency, b);
  }
  return [...out.values()];
}

/**
 * Held zakat that was handed over offline and still waits for its decision (field_held_journals): the money is gone but the
 * balance does not show it yet. In one currency, or in all of them (then only `count` means something).
 */
export async function waitingHandovers(tx: Kysely<DB>, personId: string, currency?: CurrencyCode): Promise<{ count: number; minor: bigint }> {
  const r = await sql<{ n: number; minor: string }>`
    select count(*)::int as n, coalesce(sum(e.amount_minor), 0)::text as minor
    from field_held_journals j join assistance_events e on e.id = j.event_id
    where j.state in ('held', 'approved') and e.person_id = ${personId}::uuid
      and (${currency ?? null}::text is null or e.currency = ${currency ?? null}::text)`.execute(tx);
  return { count: r.rows[0]!.n, minor: BigInt(r.rows[0]!.minor) };
}

const D = Decimal.clone({ precision: 50, rounding: Decimal.ROUND_HALF_EVEN });
// The deferred balance triggers of 0031 and the reversal match of 0032; fired at the end of post() so an unbalanced or
// unmatched journal fails there, not at commit.
const BALANCE_TRIGGERS = sql.raw('ledger_journals_balanced, ledger_entries_balanced, ledger_journals_reversal_matches');

@Injectable()
export class LedgerService {
  constructor(@Inject(RatesService) private readonly rates: RatesService) {}

  /**
   * Posts one journal in the caller's transaction. Locks every person account it touches (ordered by id, through
   * app.lock_ledger_accounts) before inserting entries, so concurrent postings on one account queue. An overdraft is
   * 409 insufficient_balance and a closed account 409 account_closed; an unbalanced journal is a programming error.
   * Taking held zakat that waiting offline handovers already gave out is 409 held_handovers_waiting.
   */
  async post(tx: Kysely<DB>, _ctx: RequestCtx, j: PostInput): Promise<{ journalId: string }> {
    try {
      const p = await sql<{ country_id: string }>`select country_id from persons where id = ${j.personId}::uuid`.execute(tx);
      const country = p.rows[0]?.country_id;
      if (!country) throw new NotFoundException('person not found');

      const accounts: string[] = [];
      for (const l of j.lines) {
        const owner = PERSON_KINDS.has(l.kind) ? (l.personId ?? j.personId) : null;
        const r = await sql<{ id: string }>`
          select app.ensure_account(${country}::uuid, ${l.kind}::text, ${owner}::uuid, ${l.money.currency}::char(3)) as id`.execute(tx);
        accounts.push(r.rows[0]!.id);
      }
      const personAccounts = [...new Set(accounts.filter((_, i) => PERSON_KINDS.has(j.lines[i]!.kind)))].sort();
      if (personAccounts.length) await sql`select app.lock_ledger_accounts(${personAccounts}::uuid[])`.execute(tx);

      if (j.kind !== 'reversal') await this.refuseWaiting(tx, j);

      const ins = await sql<{ id: string }>`
        insert into ledger_journals (country_id, kind, person_id, event_id, reverses_journal_id, donor_ref, source_ref, scope, rate_id, memo)
        values (${country}::uuid, ${j.kind}, ${j.personId}::uuid, ${j.eventId ?? null}::uuid, ${j.reversesJournalId ?? null}::uuid,
                ${j.donorRef ?? null}, ${j.sourceRef ?? null}, ${j.scope ?? null}, ${j.rateId ?? null}::uuid, ${j.memo ?? null})
        returning id`.execute(tx);
      const journalId = ins.rows[0]!.id;
      const rows = j.lines.map((l, i) =>
        sql`(${country}::uuid, ${journalId}::uuid, ${accounts[i]!}::uuid, ${l.money.currency}::char(3), ${l.money.minor.toString()}::bigint)`);
      await sql`insert into ledger_entries (country_id, journal_id, account_id, currency, amount_minor) values ${sql.join(rows)}`.execute(tx);
      await sql`set constraints ${BALANCE_TRIGGERS} immediate`.execute(tx);
      await sql`set constraints ${BALANCE_TRIGGERS} deferred`.execute(tx);
      return { journalId };
    } catch (e) {
      throw mapLedgerError(e);
    }
  }

  /**
   * With the accounts locked: a line that takes held zakat leaves enough for the handovers that still wait. Posting one of those
   * handovers is not asked (the first one decided is paid first), nor is a correction (a reversal).
   */
  private async refuseWaiting(tx: Kysely<DB>, j: PostInput): Promise<void> {
    if (j.eventId && (await sql`select 1 from field_held_journals where event_id = ${j.eventId}::uuid`.execute(tx)).rows.length) return;
    for (const l of j.lines) {
      if (l.kind !== 'held' || l.money.minor >= 0n) continue;
      const personId = l.personId ?? j.personId;
      const waiting = await waitingHandovers(tx, personId, l.money.currency);
      if (waiting.count === 0) continue;
      const b = await sql<{ b: string }>`
        select balance_minor::text as b from ledger_accounts
        where person_id = ${personId}::uuid and kind = 'held' and currency = ${l.money.currency}::char(3)`.execute(tx);
      const left = BigInt(b.rows[0]?.b ?? '0') + l.money.minor;
      // below zero the balance itself is too small, whatever waits
      if (left >= 0n && left < waiting.minor) throw new HeldHandoversWaiting(waiting.count);
    }
  }

  /** A held-zakat receipt: held +X / zakat_received -X. Needs a wakalah active on receivedOn covering the scope. */
  async recordReceipt(ctx: RequestCtx, countryId: string, input: ReceiptInput): Promise<JournalView> {
    const money = Money.parse(input.money.amount, input.money.currency);
    return this.inTx(ctx, async (tx) => {
      await this.personIn(tx, countryId, input.personId);
      await this.notFuture(tx, countryId, input.receivedOn, 'receivedOn');
      await this.requireWakalah(tx, input.personId, input.receivedOn, input.scope);
      const { journalId } = await this.post(tx, ctx, {
        kind: 'receipt', personId: input.personId, donorRef: input.donorRef, scope: input.scope,
        memo: JSON.stringify({ receivedOn: input.receivedOn, ...(input.note ? { note: input.note } : {}) }),
        lines: [{ kind: 'held', money }, { kind: 'zakat_received', money: money.negate() }],
      });
      return this.view(tx, journalId);
    });
  }

  /** Plan call 13: a balance held before the system, held +X / zakat_received -X. Needs a wakalah active on asOf (any scope). */
  async recordOpeningBalance(ctx: RequestCtx, countryId: string, input: OpeningBalanceInput): Promise<JournalView> {
    const money = Money.parse(input.money.amount, input.money.currency);
    return this.inTx(ctx, async (tx) => {
      await this.personIn(tx, countryId, input.personId);
      await this.notFuture(tx, countryId, input.asOf, 'asOf');
      await this.requireWakalah(tx, input.personId, input.asOf, null);
      const { journalId } = await this.post(tx, ctx, {
        kind: 'opening_balance', personId: input.personId, sourceRef: input.sourceRef, memo: JSON.stringify({ asOf: input.asOf }),
        lines: [{ kind: 'held', money }, { kind: 'zakat_received', money: money.negate() }],
      });
      return this.view(tx, journalId);
    });
  }

  /**
   * Converts part of a held balance at today's confirmed rates (country's date): from -> USD -> to, rounded half-even
   * once, at the target's digits. USD has the implicit rate 1 (ruling R6). Lines: held -from / fx +from and
   * held +to / fx -to. Both rate ids and values go in memo; rate_id is the from-currency rate (else the to-currency one).
   */
  async convert(ctx: RequestCtx, countryId: string, input: ConversionInput): Promise<JournalView> {
    const from = Money.parse(input.from.amount, input.from.currency);
    const toCurrency = input.toCurrency;
    if (from.currency === toCurrency) throw new MoneyCheckError('same_currency', 'choose a different target currency');
    return this.inTx(ctx, async (tx) => {
      await this.personIn(tx, countryId, input.personId);
      const today = await this.today(tx, countryId);
      const rateOf = async (c: CurrencyCode) => {
        if (c === 'USD') return { id: null, usdPerUnit: '1' };
        const r = await this.rates.rateOn(tx, c, today, countryId);
        if (!r) throw new MoneyCheckError('no_rate', `no confirmed ${c} rate on or before ${today}`);
        return r;
      };
      const fromRate = await rateOf(from.currency);
      const toRate = await rateOf(toCurrency);
      const toMinor = new D(from.minor.toString())
        .div(new D(10).pow(CURRENCY_DIGITS[from.currency]))
        .mul(fromRate.usdPerUnit)
        .div(toRate.usdPerUnit)
        .mul(new D(10).pow(CURRENCY_DIGITS[toCurrency]))
        .toDecimalPlaces(0, Decimal.ROUND_HALF_EVEN);
      if (toMinor.isZero()) throw new MoneyCheckError('conversion_too_small', 'the converted amount rounds to zero');
      const to = Money.fromMinor(BigInt(toMinor.toFixed(0)), toCurrency);
      const rateId = fromRate.id ?? toRate.id ?? undefined;
      const { journalId } = await this.post(tx, ctx, {
        kind: 'conversion', personId: input.personId, ...(rateId ? { rateId } : {}),
        memo: JSON.stringify({
          reason: input.reason, rateDate: today,
          fromRateId: fromRate.id, fromUsdPerUnit: fromRate.usdPerUnit, toRateId: toRate.id, toUsdPerUnit: toRate.usdPerUnit,
        }),
        lines: [
          { kind: 'held', money: from.negate() }, { kind: 'fx', money: from },
          { kind: 'held', money: to }, { kind: 'fx', money: to.negate() },
        ],
      });
      return this.view(tx, journalId);
    });
  }

  /** The person's held and payout_due balances per currency. Amounts are decimal strings (see BalanceView). */
  async balances(tx: Kysely<DB>, personId: string): Promise<BalanceView[]> {
    const r = await sql<AccountBalanceRow>`
      select person_id, trim(currency) as currency, kind, balance_minor::text as balance, closed_at is not null as closed
      from ledger_accounts where person_id = ${personId}::uuid and kind in ('held', 'payout_due') order by currency, kind`.execute(tx);
    return toBalances(r.rows);
  }

  /** One journal with its lines and the person's balances after it. */
  async view(tx: Kysely<DB>, journalId: string): Promise<JournalView> {
    const j = await sql<{
      id: string; kind: JournalKind; person_id: string; event_id: string | null; reverses_journal_id: string | null; donor_ref: string | null;
      source_ref: string | null; scope: WakalahScope | null; rate_id: string | null; memo: string | null; created_by: string; created_at: Date;
    }>`select id, kind, person_id, event_id, reverses_journal_id, donor_ref, source_ref, scope, rate_id, memo, created_by, created_at
       from ledger_journals where id = ${journalId}::uuid`.execute(tx);
    const row = j.rows[0]!;
    const e = await sql<{ account: AccountKind; currency: CurrencyCode; amount_minor: string }>`
      select a.kind as account, trim(e.currency) as currency, e.amount_minor::text as amount_minor
      from ledger_entries e join ledger_accounts a on a.id = e.account_id where e.journal_id = ${journalId}::uuid order by e.id`.execute(tx);
    return {
      id: row.id, kind: row.kind, personId: row.person_id, eventId: row.event_id, reversesJournalId: row.reverses_journal_id,
      donorRef: row.donor_ref, sourceRef: row.source_ref, scope: row.scope, rateId: row.rate_id, memo: row.memo,
      createdBy: row.created_by, createdAt: row.created_at.toISOString(),
      lines: e.rows.map((l) => ({ account: l.account, currency: l.currency, amount: Money.fromMinor(BigInt(l.amount_minor), l.currency).toString() })),
      balances: await this.balances(tx, row.person_id),
    };
  }

  /** withTx with the ledger error mapping also covering errors raised at commit. */
  private async inTx<T>(ctx: RequestCtx, fn: (tx: Kysely<DB>) => Promise<T>): Promise<T> {
    try {
      return await withTx(ctx, fn);
    } catch (e) {
      throw mapLedgerError(e);
    }
  }

  private async personIn(tx: Kysely<DB>, countryId: string, personId: string): Promise<void> {
    const r = await sql`select 1 from persons where id = ${personId}::uuid and country_id = ${countryId}::uuid`.execute(tx);
    if (!r.rows[0]) throw new NotFoundException('person not found');
  }

  /** Today in the country's time zone. */
  private async today(tx: Kysely<DB>, countryId: string): Promise<string> {
    const r = await sql<{ d: string }>`select to_char((now() at time zone time_zone)::date, 'YYYY-MM-DD') as d from countries where id = ${countryId}::uuid`.execute(tx);
    return r.rows[0]!.d;
  }

  private async notFuture(tx: Kysely<DB>, countryId: string, date: string, field: string): Promise<void> {
    if (date > (await this.today(tx, countryId))) throw new MoneyCheckError('future_date', `${field} is after today`);
  }

  /**
   * Receipts and opening balances (rulings R12 and R23): a wakalah in force on `on` (started, not ended, not revoked by
   * that day) that covers `scope` when one is given, AND is not revoked now: once revoked, zakat is no longer held for
   * the person, even for an earlier date. Otherwise 422 no_wakalah with a `reason`:
   *   revoked_since     a covering wakalah was in force on `on` but has been revoked since (wakalahId, revokedOn; and
   *                     newerWakalahFrom when a current covering wakalah starts after `on`);
   *   scope_not_covered a wakalah was in force on `on` but none covering `scope`;
   *   none_on_date      no wakalah was in force on `on`.
   * The rows are share-locked until commit, in id order like every other wakalah lock (ruling R25: no deadlock with
   * WakalahService.revokeIn), so a revocation either waits for this posting and sees its balance, or commits first and
   * this check sees the revocation.
   */
  private async requireWakalah(tx: Kysely<DB>, personId: string, on: string, scope: WakalahScope | null): Promise<void> {
    const r = await sql<{ id: string; covers: boolean; revoked_at: Date | null; revoked_on: string | null }>`
      select w.id, (${scope}::text is null or ${scope}::text = any (w.scopes)) as covers, w.revoked_at,
             to_char((w.revoked_at at time zone c.time_zone)::date, 'YYYY-MM-DD') as revoked_on
      from wakalah_authorizations w join countries c on c.id = w.country_id
      where w.person_id = ${personId}::uuid and w.valid_from <= ${on}::date and (w.valid_until is null or w.valid_until >= ${on}::date)
        and (w.revoked_at is null or (w.revoked_at at time zone c.time_zone)::date > ${on}::date)
      order by w.id
      for share of w`.execute(tx);
    const covering = r.rows.filter((w) => w.covers);
    if (covering.some((w) => w.revoked_at === null)) return;
    // the most recently revoked covering wakalah
    const revoked = [...covering].sort((a, b) => b.revoked_at!.getTime() - a.revoked_at!.getTime())[0];
    if (revoked) {
      const newer = await sql<{ valid_from: string }>`
        select w.valid_from::text as valid_from
        from wakalah_authorizations w join countries c on c.id = w.country_id
        where w.person_id = ${personId}::uuid and w.revoked_at is null and w.valid_from > ${on}::date
          and (w.valid_until is null or w.valid_until >= (now() at time zone c.time_zone)::date)
          and (${scope}::text is null or ${scope}::text = any (w.scopes))
        order by w.valid_from limit 1`.execute(tx);
      const from = newer.rows[0]?.valid_from;
      const base = { reason: 'revoked_since', wakalahId: revoked.id, revokedOn: revoked.revoked_on, date: on };
      if (from) {
        throw new MoneyCheckError('no_wakalah',
          `The wakalah in force on ${on} was revoked on ${revoked.revoked_on}, and this person's current wakalah starts on ${from}, after that date. `
            + `Zakat can be held for them only from ${from}: check the date, or use ${from} or later.`,
          { ...base, newerWakalahFrom: from });
      }
      throw new MoneyCheckError('no_wakalah',
        `This person's wakalah was revoked on ${revoked.revoked_on}, so zakat can no longer be held for them. Record a new wakalah first.`, base);
    }
    if (r.rows.length && scope) {
      throw new MoneyCheckError('no_wakalah',
        `This person's wakalah in force on ${on} does not cover ${scope}. Record a wakalah that covers ${scope}, or choose a scope their wakalah covers.`,
        { reason: 'scope_not_covered', scope, date: on });
    }
    throw new MoneyCheckError('no_wakalah',
      `This person had no wakalah in force on ${on}, so zakat cannot be held for them for that date. Record a wakalah first; back-date its start if it was signed earlier.`,
      { reason: 'none_on_date', date: on });
  }
}
