import { sql, type Kysely } from 'kysely';
import { fetchFeedPrices, RatesFeedError, type FeedPrices } from '@bms/shared';

export interface RatesFeedDeps {
  db: Kysely<any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  /** The Open Exchange Rates app id (OXR_APP_ID). Absent: the feed is off. Never logged. */
  appId?: string;
  fetch: typeof fetch;
  log: (line: Record<string, unknown>) => void;
}

/**
 * Proposes the day's FX and metal rates from Open Exchange Rates for Finance to confirm (never confirms). The day is the response
 * timestamp's UTC date. app.propose_feed_rate adds a row only when none exists for that date and currency, so a rerun adds nothing and
 * a manual entry wins. No app id: logs rates_feed.off. A failed call logs the status or the kind of failure only, never the key.
 */
export async function runRatesFeed(d: RatesFeedDeps): Promise<{ proposed: number }> {
  if (!d.appId) {
    d.log({ event: 'rates_feed.off' });
    return { proposed: 0 };
  }
  let feed: FeedPrices;
  try {
    feed = await fetchFeedPrices(d.appId, d.fetch);
  } catch (e) {
    if (!(e instanceof RatesFeedError)) throw e;
    d.log({ level: 'error', event: 'rates_feed.failed', ...(e.status === null ? { error: e.kind } : { status: e.status }) });
    return { proposed: 0 };
  }
  for (const symbol of feed.missing) d.log({ event: 'rates_feed.symbol_missing', symbol });
  let proposed = 0;
  for (const { currency, usdPerUnit } of feed.rates) {
    const r = await sql<{ added: boolean }>`select app.propose_feed_rate(${feed.date}::date, ${currency}::char(3), ${usdPerUnit}::numeric) as added`.execute(d.db);
    if (r.rows[0]?.added) proposed++;
  }
  d.log({ event: 'rates_feed.done', date: feed.date, proposed });
  return { proposed };
}
