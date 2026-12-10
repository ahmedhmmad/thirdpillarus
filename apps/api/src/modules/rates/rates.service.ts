import { Inject, Injectable, Logger, UnprocessableEntityException } from '@nestjs/common';
import Decimal from 'decimal.js';
import { sql, type Kysely } from 'kysely';
import { metalToUsdPerGram24k, normalizeDigits, type CurrencyCode } from '@bms/shared';
import type { DB } from '../../platform/db';
import { withTx, type RequestCtx } from '../../platform/tx';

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
const DEFAULT_RANGES = { XAU: { min: '20', max: '500' }, XAG: { min: '0.2', max: '10' } } as const;
// Gold/silver ratio: outside 30..150 is blocked; 30..50 and 110..150 need an acknowledged reason.
const RATIO = { blockLow: 30, warnLow: 50, warnHigh: 110, blockHigh: 150 };
const CHANGE_LIMIT = new D('0.10');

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
  constructor(@Inject(RATE_ALERTS) private readonly alerts: RateAlerts) {}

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
   * Validates every effective rate of the day (for the given scope) and confirms the proposed ones.
   * `reasons` acknowledges warnings: key 'ratio' for the gold/silver ratio, or a currency code for a >10% move.
   */
  async confirmDay(ctx: RequestCtx, date: string, countryId: string | null, reasons: Record<string, string>): Promise<void> {
    checkDate(date);
    await withTx(ctx, async (tx) => {
      const eff = (
        await sql<DbRate>`
          select ${COLS} from rates
          where rate_date = ${date}::date and country_id is not distinct from ${countryId}::uuid and ${NOT_SUPERSEDED}`.execute(tx)
      ).rows;
      const proposed = eff.filter((r) => r.status === 'proposed');
      if (proposed.length === 0) return;
      const used: Record<string, string> = {};
      const reasonFor = (key: string): string | undefined => {
        const t = reasons[key]?.trim();
        if (t) used[key] = t;
        return t || undefined;
      };

      // 1. Plausible range per metal.
      const settings = countryId
        ? (await sql<{ settings: Record<string, unknown> }>`select settings from countries where id = ${countryId}::uuid`.execute(tx)).rows[0]?.settings
        : undefined;
      const metals: Partial<Record<'XAU' | 'XAG', Decimal>> = {};
      for (const r of eff) {
        if (r.currency !== 'XAU' && r.currency !== 'XAG') continue;
        const v = new D(r.usd_per_unit);
        metals[r.currency] = v;
        const key = r.currency === 'XAU' ? 'gold' : 'silver';
        const cfg = (settings as { rates?: Record<string, { min?: string; max?: string }> } | undefined)?.rates?.[key];
        const def = DEFAULT_RANGES[r.currency];
        const min = new D(cfg?.min ?? def.min);
        const max = new D(cfg?.max ?? def.max);
        if (v.lt(min) || v.gt(max)) {
          throw new RateCheckError('out_of_range', `${r.currency} ${v.toFixed()} USD/g is outside the plausible range ${min.toFixed()}-${max.toFixed()}`);
        }
      }
      // 2. Gold and silver must arrive together; 3. their ratio.
      if (Boolean(metals.XAU) !== Boolean(metals.XAG)) {
        throw new RateCheckError('metal_missing', `Only ${metals.XAU ? 'gold' : 'silver'} is present; ${metals.XAU ? 'silver' : 'gold'} is also required`);
      }
      if (metals.XAU && metals.XAG) {
        const ratio = metals.XAU.div(metals.XAG);
        if (ratio.lt(RATIO.blockLow) || ratio.gt(RATIO.blockHigh)) {
          throw new RateCheckError('ratio_blocked', `Gold/silver ratio ${ratio.toFixed(1)} is implausible`);
        }
        if ((ratio.lt(RATIO.warnLow) || ratio.gt(RATIO.warnHigh)) && !reasonFor('ratio')) {
          throw new RateCheckError('ratio_warning', `Gold/silver ratio ${ratio.toFixed(1)} is unusual; a reason (key "ratio") is required`);
        }
      }
      // 4. Day-over-day change against the latest earlier confirmed rate.
      for (const r of proposed) {
        const prev = await this.latestConfirmed(tx, r.currency, date, countryId, true);
        if (!prev) continue;
        const change = new D(r.usd_per_unit).minus(prev.usd_per_unit).abs().div(prev.usd_per_unit);
        if (change.gt(CHANGE_LIMIT) && !reasonFor(r.currency)) {
          throw new RateCheckError('large_change', `${r.currency} moved ${change.times(100).toFixed(1)}% (>10%) since ${prev.rate_date}; a reason (key "${r.currency}") is required`);
        }
      }
      for (const r of proposed) await sql`select app.confirm_rate(${r.id}::uuid)`.execute(tx);
      for (const [key, reason] of Object.entries(used)) {
        await sql`select app.audit_business('rate_confirm_reason', ${reason}, ${JSON.stringify({ date, countryId, key })}::jsonb)`.execute(tx);
      }
    });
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
