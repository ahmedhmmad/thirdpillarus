import { sql, type Kysely } from 'kysely';
import type { DB } from './db';

export type RequestCtx = { userId: string; countryIds: string[]; requestId: string };

/**
 * Run fn in a transaction with the session scope (user, request, countries) set
 * transaction-locally, so RLS and the audit trigger see it and nothing leaks across
 * pooled connections.
 */
export async function withTxOn<T>(db: Kysely<DB>, ctx: RequestCtx, fn: (tx: Kysely<DB>) => Promise<T>): Promise<T> {
  return db.transaction().execute(async (tx) => {
    await sql`select set_config('app.user_id', ${ctx.userId}, true),
                     set_config('app.request_id', ${ctx.requestId}, true),
                     set_config('app.country_ids', ${ctx.countryIds.join(',')}, true)`.execute(tx);
    return fn(tx);
  });
}

let bound: Kysely<DB> | undefined;
/** Called by PlatformModule so feature code can use the two-argument withTx. */
export function bindDb(db: Kysely<DB>): void {
  bound = db;
}

export function withTx<T>(ctx: RequestCtx, fn: (tx: Kysely<DB>) => Promise<T>): Promise<T> {
  if (!bound) throw new Error('Database not bound; PlatformModule not initialised');
  return withTxOn(bound, ctx, fn);
}
