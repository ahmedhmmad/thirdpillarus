import { Inject, Injectable, Logger, Optional, UnprocessableEntityException } from '@nestjs/common';
import Decimal from 'decimal.js';
import { sql, type Kysely } from 'kysely';
import { metalToUsdPerGram24k, normalizeDigits, type CurrencyCode } from '@bms/shared';
import type { DB } from '../../platform/db';
import { pgCode } from '../../platform/errors';
import { withTx, type RequestCtx } from '../../platform/tx';
import { RECHECK_ENQUEUE, type RecheckEnqueue } from '../notify/recheck.port';
import { SWEEP_ENQUEUE, type SweepEnqueue } from '../notify/sweep.port';

export const RATE_ALERTS = Symbol('BMS_RATE_ALERTS');
/** Wired to Finance email by NotifyModule (FinanceRateAlerts); tests use a recording fake. */
export interface RateAlerts {
  staleRate(ctx: RequestCtx, a: { currency: string; date: string; rateDate: string; countryId?: string }): void | Promise<void>;
}

export interface RateRow {
  id: string;
  rateDate: string;
  currency: string;
  countryId: string | null;
  usdPerUnit: string;
  source: 'manual' | 'feed';
  status: 'proposed' | 'confirmed';
  supersedesId: string | null;
  reason: string | null;
}

export interface EnterInput {
  rateDate: string;
  currency: string;
  countryId?: string | null;
  /** USD per 1 unit (USD per gram of 24k for XAU/XAG). Exactly one of usdPerUnit / metal. */
  usdPerUnit?: string;
  metal?: { price: string; priceCurrency: string; unit: 'gram' | 'troy_ounce'; karat: 24 | 21 | 18; fxUsdPerUnit?: string };
  source: 'manual' | 'feed';
  reason?: string;
}

export class RateCheckError extends UnprocessableEntityException {
  constructor(readonly code: string, message: string) {
    super({ error: code, message });
  }
}

const D = Decimal.clone({ precision: 30, rounding: Decimal.ROUND_HALF_EVEN });
const STALE_DAYS = 3;

interface DbRate {
  id: string; rate_date: string; currency: string; country_id: string | null; usd_per_unit: string;
  source: 'manual' | 'feed'; status: 'proposed' | 'confirmed'; supersedes_id: string | null; reason: string | null;
}
const COLS = sql`id, to_char(rate_date, 'YYYY-MM-DD') as rate_date, trim(currency) as currency, country_id, usd_per_unit::text as usd_per_unit, source, status, supersedes_id, reason`;
const toRow = (r: DbRate): RateRow => ({
  id: r.id, rateDate: r.rate_date, currency: r.currency, countryId: r.country_id, usdPerUnit: r.usd_per_unit,
  source: r.source, status: r.status, supersedesId: r.supersedes_id, reason: r.reason,
});
// "effective" = not superseded by a later correction.
const NOT_SUPERSEDED = sql`not exists (select 1 from rates s where s.supersedes_id = rates.id)`;

function checkDate(d: string): void {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d);
  const ok = m && (() => { const t = new Date(Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!)); return t.getUTCFullYear() === +m[1]! && t.getUTCMonth() === +m[2]! - 1 && t.getUTCDate() === +m[3]!; })();
  if (!ok) throw new RateCheckError('invalid_date', `Invalid calendar date: ${JSON.stringify(d)}`);
}

function positive(s: string, what: string): string {
  const t = normalizeDigits(s).trim();
  if (!/^\d+(\.\d+)?$/.test(t)) throw new RateCheckError('invalid_rate', `Invalid ${what}`);
  const d = new D(t);
  if (d.isZero()) throw new RateCheckError('invalid_rate', `${what} must be greater than zero`);
  if (d.decimalPlaces() > 10) throw new RateCheckError('invalid_rate', `${what} has more than 10 decimals`);
  return d.toFixed(10);
}

@Injectable()
export class RatesService {
  private readonly log = new Logger('RatesService');
  constructor(
    @Inject(RATE_ALERTS) private readonly alerts: RateAlerts,
    @Optional() @Inject(RECHECK_ENQUEUE) private readonly recheck?: RecheckEnqueue,
    @Optional() @Inject(SWEEP_ENQUEUE) private readonly sweep?: SweepEnqueue,
  ) {}

  async enter(ctx: RequestCtx, input: EnterInput): Promise<RateRow> {
    const countryId = input.countryId ?? null;
    checkDate(input.rateDate);
    return withTx(ctx, async (tx) => {
      let usd: string;
      if (input.metal) {
        if (input.currency !== 'XAU' && input.currency !== 'XAG') throw new RateCheckError('invalid_rate', 'metal quotes apply to XAU/XAG only');
        const m = input.metal;
        let fx = m.fxUsdPerUnit;
        if (m.priceCurrency !== 'USD' && fx === undefined) {
          fx = (await this.latestConfirmed(tx, m.priceCurrency, input.rateDate, null))?.usd_per_unit;
          if (fx === undefined) throw new RateCheckError('missing_fx', `No confirmed ${m.priceCurrency} rate to convert from`);
        }
        try {
          usd = metalToUsdPerGram24k({
            price: normalizeDigits(m.price).trim(), currency: m.priceCurrency as CurrencyCode | 'USD', unit: m.unit, karat: m.karat,
            ...(fx !== undefined ? { usdPerUnit: fx } : {}),
          });
        } catch (e) {
          throw new RateCheckError('invalid_rate', (e as Error).message);
        }
        if (new D(usd).isZero()) throw new RateCheckError('invalid_rate', 'Metal price rounds to zero');
      } else if (input.usdPerUnit !== undefined) {
        usd = positive(input.usdPerUnit, 'usdPerUnit');
      } else {
        throw new RateCheckError('invalid_rate', 'usdPerUnit or metal required');
      }
      if (countryId && input.currency !== 'XAU' && input.currency !== 'XAG') {
        throw new RateCheckError('invalid_rate', 'only metal rates can be country-specific');
      }
      const prev = await sql<{ id: string }>`
        select id from rates
        where rate_date = ${input.rateDate}::date and currency = ${input.currency} and country_id is not distinct from ${countryId}::uuid
          and ${NOT_SUPERSEDED}`.execute(tx);
      const supersedes = prev.rows[0]?.id ?? null;
      const ins = await sql<DbRate>`
        insert into rates (rate_date, currency, country_id, usd_per_unit, source, status, supersedes_id, reason)
        values (${input.rateDate}::date, ${input.currency}, ${countryId}::uuid, ${usd}::numeric, ${input.source}, 'proposed', ${supersedes}::uuid, ${input.reason ?? null})
        returning ${COLS}`.execute(tx);
      return toRow(ins.rows[0]!);
    });
  }

  /** Rows (RLS-filtered) for a date, corrections included. */
  async list(ctx: RequestCtx, date: string): Promise<RateRow[]> {
    return withTx(ctx, async (tx) => {
      const r = await sql<DbRate>`select ${COLS} from rates where rate_date = ${date}::date order by created_at`.execute(tx);
      return r.rows.map(toRow);
    });
  }

  /**
   * Confirms the proposed rates of the day (for the given scope). All validation (range, gold+silver pair,
   * ratio band, >10% change) is enforced by app.confirm_day in the database; this only maps its errors.
   * `reasons` acknowledges warnings: key 'ratio' for the gold/silver ratio, or a currency code for a >10% move.
   */
  async confirmDay(ctx: RequestCtx, date: string, countryId: string | null, reasons: Record<string, string>): Promise<void> {
    checkDate(date);
    try {
      await withTx(ctx, async (tx) => {
        await sql`select app.confirm_day(${date}::date, ${countryId}::uuid, ${JSON.stringify(reasons)}::jsonb)`.execute(tx);
        // New confirmed rates can move people across the nisab: the worker rechecks, queued in this same transaction.
        await this.recheck?.enqueue(tx, { countryId, reason: 'rates' });
        // Events saved without a rate get their USD value once a confirmed rate covers them: one sweep per FX currency
        // confirmed for the day (FX rates are global only; metals never price an event).
        if (this.sweep && countryId === null) {
          const fx = await sql<{ currency: string }>`
            select distinct trim(currency) as currency from rates
            where rate_date = ${date}::date and country_id is null and status = 'confirmed' and currency not in ('XAU', 'XAG')
            order by 1`.execute(tx);
          for (const r of fx.rows) await this.sweep.enqueue(tx, { currency: r.currency });
        }
      });
    } catch (e) {
      if (pgCode(e) === 'BR422') {
        const m = /^([a-z_]+): ([\s\S]*)$/.exec((e as Error).message);
        throw new RateCheckError(m?.[1] ?? 'rate_check', m?.[2] ?? (e as Error).message);
      }
      throw e;
    }
  }

  /** Latest confirmed rate on or before `date` across local and global scope (corrections win; local wins only on the same date). */
  async rateFor(ctx: RequestCtx, currency: string, date: string, countryId?: string): Promise<{ id: string; usdPerUnit: string; stale: boolean } | null> {
    checkDate(date);
    const found = await withTx(ctx, async (tx) => {
      const row = await this.latestConfirmed(tx, currency, date, countryId ?? null, false, Boolean(countryId));
      if (!row) return null;
      const age = await sql<{ days: number }>`select (${date}::date - ${row.rate_date}::date)::int as days`.execute(tx);
      return { row, stale: age.rows[0]!.days > STALE_DAYS };
    });
    if (!found) return null;
    if (found.stale) {
      try {
        await this.alerts.staleRate(ctx, { currency, date, rateDate: found.row.rate_date, ...(countryId ? { countryId } : {}) });
      } catch (e) {
        this.log.error(`stale-rate alert failed: ${(e as Error).message}`);
      }
    }
    return { id: found.row.id, usdPerUnit: found.row.usd_per_unit, stale: found.stale };
  }

  /**
   * rateFor's lookup inside the caller's transaction: the latest confirmed rate on or before `date`, local and global
   * scope (corrections win; a local rate wins only on the same date). No stale alert: the caller decides what to do
   * with an old rate. FX currencies only ever have global rows (the rates CHECK allows a country only for XAU/XAG).
   */
  async rateOn(tx: Kysely<DB>, currency: string, date: string, countryId?: string): Promise<{ id: string; usdPerUnit: string; rateDate: string } | null> {
    checkDate(date);
    const row = await this.latestConfirmed(tx, currency, date, countryId ?? null, false, true);
    return row ? { id: row.id, usdPerUnit: row.usd_per_unit, rateDate: row.rate_date } : null;
  }

  private async latestConfirmed(tx: Kysely<DB>, currency: string, date: string, countryId: string | null, strictlyBefore = false, withGlobal = false): Promise<DbRate | undefined> {
    const cmp = strictlyBefore ? sql`<` : sql`<=`;
    const r = await sql<DbRate>`
      select ${COLS} from rates
      where currency = ${currency} and ${withGlobal ? sql`(country_id is null or country_id = ${countryId}::uuid)` : sql`country_id is not distinct from ${countryId}::uuid`}
        and rate_date ${cmp} ${date}::date and status = 'confirmed'
        and not exists (select 1 from rates s where s.supersedes_id = rates.id and s.status = 'confirmed')
      order by rate_date desc, (country_id is not null) desc, created_at desc limit 1`.execute(tx);
    return r.rows[0];
  }
}
