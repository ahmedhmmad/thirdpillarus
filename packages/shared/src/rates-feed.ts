import { feedFxUsdPerUnit, feedMetalUsdPerGram } from './metals';

/** What the feed brings: three currencies (USD per unit) and two metals (USD per gram of 24k). */
export const FEED_FX = ['EGP', 'ILS', 'JOD'] as const;
export const FEED_METALS = ['XAU', 'XAG'] as const;
export type FeedCurrency = (typeof FEED_FX)[number] | (typeof FEED_METALS)[number];

const TIMEOUT_MS = 15_000;

/** Why there are no prices. Never holds the key or the address (the key is in it): only an HTTP status or the kind of failure. */
export class RatesFeedError extends Error {
  constructor(readonly status: number | null, readonly kind: string) {
    super(`rates feed failed: ${status ?? kind}`);
  }
}

export interface FeedPrices {
  /** The UTC day of the answer's own timestamp. */
  date: string;
  rates: Array<{ currency: FeedCurrency; usdPerUnit: string }>;
  missing: FeedCurrency[];
}

/** A JSON number as plain decimal text (String(5e-7) would be an exponent, which the metal helpers refuse). */
const plain = (n: number): string => (String(n).includes('e') ? n.toFixed(20) : String(n));

/** Today's prices from Open Exchange Rates. One copy for the daily job and the button on the Rates page. Saves nothing. */
export async function fetchFeedPrices(appId: string, fetchFn: typeof fetch): Promise<FeedPrices> {
  let payload: { timestamp?: unknown; rates?: Record<string, unknown> | null };
  try {
    const res = await fetchFn(
      `https://openexchangerates.org/api/latest.json?app_id=${encodeURIComponent(appId)}&symbols=${[...FEED_FX, ...FEED_METALS].join(',')}`,
      { signal: AbortSignal.timeout(TIMEOUT_MS) },
    );
    if (!res.ok) throw new RatesFeedError(res.status, 'http');
    payload = (await res.json()) as typeof payload;
  } catch (e) {
    if (e instanceof RatesFeedError) throw e;
    throw new RatesFeedError(null, e instanceof Error ? e.name : 'unknown'); // the error's text could carry the address
  }
  const ts = payload?.timestamp;
  if (typeof ts !== 'number' || !Number.isFinite(ts) || !payload.rates || typeof payload.rates !== 'object') throw new RatesFeedError(null, 'bad_response');
  const out: FeedPrices = { date: new Date(ts * 1000).toISOString().slice(0, 10), rates: [], missing: [] };
  for (const currency of [...FEED_FX, ...FEED_METALS]) {
    const v = payload.rates[currency];
    if (typeof v !== 'number' || !(v > 0)) { out.missing.push(currency); continue; }
    const metal = (FEED_METALS as readonly string[]).includes(currency);
    out.rates.push({ currency, usdPerUnit: metal ? feedMetalUsdPerGram(plain(v)) : feedFxUsdPerUnit(plain(v)) });
  }
  return out;
}
