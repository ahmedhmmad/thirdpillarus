import { sql, type Kysely } from 'kysely';
import { feedFxUsdPerUnit, feedMetalUsdPerGram } from '@bms/shared';

const FX = ['EGP', 'ILS', 'JOD'] as const;
const METALS = ['XAU', 'XAG'] as const;
const FETCH_TIMEOUT_MS = 15_000;

export interface RatesFeedDeps {
  db: Kysely<any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  /** The Open Exchange Rates app id (OXR_APP_ID). Absent: the feed is off. Never logged. */
  appId?: string;
  fetch: typeof fetch;
  log: (line: Record<string, unknown>) => void;
}

/** A JSON number as plain decimal text (String(5e-7) would be an exponent, which the shared helpers refuse). */
const plain = (n: number): string => (String(n).includes('e') ? n.toFixed(20) : String(n));

/**
 * Proposes the day's FX and metal rates from Open Exchange Rates for Finance to confirm (never confirms). The day is the response
 * timestamp's UTC date. app.propose_feed_rate adds a row only when none exists for that date and currency, so a rerun adds nothing and
 * a manual entry wins. No app id: logs rates_feed.off. A failed call logs the status only; the key is only in the URL built inside the call.
 */
export async function runRatesFeed(d: RatesFeedDeps): Promise<{ proposed: number }> {
  if (!d.appId) {
    d.log({ event: 'rates_feed.off' });
    return { proposed: 0 };
  }
  let payload: { timestamp?: unknown; rates?: Record<string, unknown> };
  try {
    const res = await d.fetch(
      `https://openexchangerates.org/api/latest.json?app_id=${encodeURIComponent(d.appId)}&symbols=${[...FX, ...METALS].join(',')}`,
      { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) },
    );
    if (!res.ok) {
      d.log({ level: 'error', event: 'rates_feed.failed', status: res.status });
      return { proposed: 0 };
    }
    payload = (await res.json()) as typeof payload;
  } catch (e) {
    // The error text could carry the URL: name the kind only.
    d.log({ level: 'error', event: 'rates_feed.failed', error: e instanceof Error ? e.name : 'unknown' });
    return { proposed: 0 };
  }
  const ts = payload.timestamp;
  if (typeof ts !== 'number' || !Number.isFinite(ts) || !payload.rates || typeof payload.rates !== 'object') {
    d.log({ level: 'error', event: 'rates_feed.failed', error: 'bad_response' });
    return { proposed: 0 };
  }
  const date = new Date(ts * 1000).toISOString().slice(0, 10);
  let proposed = 0;
  for (const symbol of [...FX, ...METALS]) {
    const v = payload.rates[symbol];
    if (typeof v !== 'number' || !(v > 0)) {
      d.log({ event: 'rates_feed.symbol_missing', symbol });
      continue;
    }
    const usd = (FX as readonly string[]).includes(symbol) ? feedFxUsdPerUnit(plain(v)) : feedMetalUsdPerGram(plain(v));
    const r = await sql<{ added: boolean }>`select app.propose_feed_rate(${date}::date, ${symbol}::char(3), ${usd}::numeric) as added`.execute(d.db);
    if (r.rows[0]?.added) proposed++;
  }
  d.log({ event: 'rates_feed.done', date, proposed });
  return { proposed };
}
