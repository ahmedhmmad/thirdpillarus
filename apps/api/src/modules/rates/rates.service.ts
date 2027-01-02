import { Inject, Injectable, Logger, Optional, UnprocessableEntityException } from '@nestjs/common';
import Decimal from 'decimal.js';
import { sql, type Kysely } from 'kysely';
import { fetchFeedPrices, metalToUsdPerGram24k, normalizeDigits, RatesFeedError, type CurrencyCode, type FeedPrices } from '@bms/shared';
import type { DB } from '../../platform/db';
import { pgCode } from '../../platform/errors';
import { logWarn, registerLogSecrets } from '../../platform/log';
import { withTx, type RequestCtx } from '../../platform/tx';
import { RECHECK_ENQUEUE, type RecheckEnqueue } from '../notify/recheck.port';
import { SWEEP_ENQUEUE, type SweepEnqueue } from '../notify/sweep.port';

export const RATE_ALERTS = Symbol('BMS_RATE_ALERTS');
/** Wired to Finance email by NotifyModule (FinanceRateAlerts); tests use a recording fake. */
export interface RateAlerts {
  staleRate(ctx: RequestCtx, a: { currency: string; date: string; rateDate: string; countryId?: string }): void | Promise<void>;
}

/** The price service the button on the Rates page asks (the daily job in the worker has its own). No appId: the button says it is not set up. */
export const RATES_FEED = Symbol('BMS_RATES_FEED');
export interface RatesFeedConfig { appId?: string; fetch: typeof fetch }

/** What a fetch brought. `inUse` is the confirmed rate the system uses for that day now; null when there is none. */
export interface FetchedRates {
  date: string;
  rates: Array<{ currency: string; usdPerUnit: string; status: 'proposed' | 'confirmed'; inUse: string | null }>;
  missing: string[];
}

/** What a country's nisab is worked out from: the metal and weight in force there, and today's price in use (null: none). */
export interface NisabBasis { metal: 'XAU' | 'XAG'; grams: string; priceSource: 'global' | 'local'; usdPerGram: string | null }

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
  /** `params` fill the web's own text for the code (rates.err.<code>); the message stays English. */
  constructor(readonly code: string, message: string, params: Record<string, string> = {}) {
    super({ error: code, message, params });
  }
}

const D = Decimal.clone({ precision: 30, rounding: Decimal.ROUND_HALF_EVEN });

/** The figures in a refusal of app.confirm_day (migration 0014), read from its text; {} when the text is not known. */
export function rateParams(code: string, text: string): Record<string, string> {
  let m: RegExpExecArray | null;
  switch (code) {
    case 'large_change':
      m = /^([A-Z]{3}) moved ([\d.]+) ?% .*since (\d{4}-\d{2}-\d{2})/.exec(text);
      return m ? { currency: m[1]!, percent: m[2]!, since: m[3]! } : {};
    case 'ratio_warning':
    case 'ratio_blocked':
      m = /ratio ([\d.]+)/.exec(text);
      return m ? { ratio: m[1]! } : {};
    case 'out_of_range':
      m = /^(XAU|XAG) ([\d.]+) USD\/g .*range ([\d.]+)-([\d.]+)$/.exec(text);
      return m ? { currency: m[1]!, value: new D(m[2]!).toDecimalPlaces(4).toString(), min: m[3]!, max: m[4]! } : {};
    case 'metal_missing': // names the metal that is missing, not the one present
      m = /^Only (gold|silver)/.exec(text);
      return m ? { currency: m[1] === 'gold' ? 'XAG' : 'XAU' } : {};
    default:
      return {};
  }
}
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
    @Optional() @Inject(RATES_FEED) private readonly feed?: RatesFeedConfig,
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
          if (fx === undefined) throw new RateCheckError('missing_fx', `No confirmed ${m.priceCurrency} rate to convert from`, { currency: m.priceCurrency });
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

  /**
   * Asks the price service now and saves what it says as proposed global rates: a new row when the day has none, a correction when its
   * newest row (by hand or from the feed) has another value. Nothing uses a proposed rate until Finance confirms the day.
   */
  async fetchNow(ctx: RequestCtx): Promise<FetchedRates> {
    if (!this.feed?.appId) throw new RateCheckError('feed_off', 'No price service key is set on this server. A System Admin must have it added. Until then enter the prices by hand.');
    registerLogSecrets([this.feed.appId]);
    let feed: FeedPrices;
    try {
      feed = await fetchFeedPrices(this.feed.appId, this.feed.fetch);
    } catch (e) {
      if (!(e instanceof RatesFeedError)) throw e;
      logWarn('rates_fetch.failed', { reason: e.status ?? e.kind });
      if (e.status === 401 || e.status === 403) throw new RateCheckError('feed_key', 'The price service refused our key. A System Admin must have it checked. Until then enter the prices by hand.');
      if (e.status === 429) throw new RateCheckError('feed_limit', 'The price service says our plan has no requests left. Enter the prices by hand, or ask a System Admin to have the plan checked.');
      throw new RateCheckError('feed_unavailable', 'The price service did not answer. Try again in a few minutes, or enter the prices by hand.');
    }
    return withTx(ctx, async (tx) => {
      await sql`select pg_advisory_xact_lock(hashtext('bms.rates.fetch'))`.execute(tx); // two people pressing at once
      const rates: FetchedRates['rates'] = [];
      for (const r of feed.rates) {
        const newest = async () => (await sql<DbRate & { same: boolean }>`
          select ${COLS}, usd_per_unit = ${r.usdPerUnit}::numeric as same from rates
          where rate_date = ${feed.date}::date and currency = ${r.currency} and country_id is null and ${NOT_SUPERSEDED}`.execute(tx)).rows[0];
        const before = await newest();
        if (!before?.same) {
          // on conflict: the daily job or a hand entry saved one in this same moment; that one is then shown
          await sql`
            insert into rates (rate_date, currency, country_id, usd_per_unit, source, status, supersedes_id)
            values (${feed.date}::date, ${r.currency}, null, ${r.usdPerUnit}::numeric, 'feed', 'proposed', ${before?.id ?? null}::uuid)
            on conflict do nothing`.execute(tx);
        }
        const now = (await newest())!;
        const used = await this.latestConfirmed(tx, r.currency, feed.date, null);
        rates.push({ currency: r.currency, usdPerUnit: now.usd_per_unit, status: now.status, inUse: used?.usd_per_unit ?? null });
      }
      return { date: feed.date, rates, missing: feed.missing };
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
   * ratio band, >10% change, open distributions) is enforced by app.confirm_day in the database; this only maps its errors.
   * `reasons` acknowledges warnings: key 'ratio' for the gold/silver ratio, a currency code for a >10% move,
   * or 'distributions' with the reference codes of the open distributions the refusal named.
   * Answers how many rates were waiting, so 0 means nothing was confirmed.
   */
  async confirmDay(ctx: RequestCtx, date: string, countryId: string | null, reasons: Record<string, string>): Promise<number> {
    checkDate(date);
    try {
      return await withTx(ctx, async (tx) => {
        const waiting = await sql<{ n: number }>`
          select count(*)::int as n from rates
          where rate_date = ${date}::date and country_id is not distinct from ${countryId}::uuid and status = 'proposed'
            and ${NOT_SUPERSEDED}`.execute(tx);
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
        return waiting.rows[0]!.n;
      });
    } catch (e) {
      if (pgCode(e) === 'BR422') {
        const m = /^([a-z_]+): ([\s\S]*)$/.exec((e as Error).message);
        const code = m?.[1] ?? 'rate_check';
        const text = m?.[2] ?? (e as Error).message;
        throw new RateCheckError(code, text, code === 'open_distributions' ? JSON.parse((e as { detail: string }).detail) as Record<string, string> : rateParams(code, text));
      }
      throw e;
    }
  }

  /**
   * The nisab's basis in each of the countries, as the zakat assessment there reads it (the same two database functions): the country's own
   * settings, else the global ones; null when neither is in force. Settings can be saved for one country only, so "all countries" has no single answer.
   */
  async nisabBasis(ctx: RequestCtx, countryIds: string[]): Promise<Array<{ countryId: string; nisab: NisabBasis | null }>> {
    return withTx(ctx, async (tx) => {
      const r = await sql<{ country_id: string;  metal: 'gold' | 'silver'; grams: string; source: 'global' | 'local'; ok: boolean; gold: string | null; silver: string | null }>`
        select c.id as country_id, s.threshold_metal as metal, s.price_source as source, p.ok, p.gold_usd as gold, p.silver_usd as silver,
               trim_scale(case when s.threshold_metal = 'gold' then s.gold_nisab_grams else s.silver_nisab_grams end)::text as grams
        from unnest(${sql.val(countryIds)}::uuid[]) c(id)
        cross join lateral app.current_zakat_settings(c.id) s
        cross join lateral app.zakat_prices(c.id, s.price_source, s.threshold_metal, null) p`.execute(tx);
      return countryIds.map((countryId) => {
        const s = r.rows.find((x) => x.country_id === countryId);
        return { countryId, nisab: s ? { metal: s.metal === 'gold' ? 'XAU' : 'XAG', grams: s.grams, priceSource: s.source, usdPerGram: s.ok ? (s.metal === 'gold' ? s.gold : s.silver) : null } : null };
      });
    });
  }

  /** Latest confirmed rate on or before `date` across local and global scope (corrections win; local wins only on the same date). */
  async rateFor(ctx: RequestCtx, currency: string, date: string, countryId?: string): Promise<{ id: string; usdPerUnit: string; rateDate: string; stale: boolean } | null> {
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
    return { id: found.row.id, usdPerUnit: found.row.usd_per_unit, rateDate: found.row.rate_date, stale: found.stale };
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
