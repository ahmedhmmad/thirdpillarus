import { AsyncLocalStorage } from 'node:async_hooks';
import { sql, type Kysely } from 'kysely';
import type { DB } from './db';

export type RequestCtx = {
  userId: string;
  countryIds: string[];
  requestId: string;
  /** Countries (within countryIds) where the user effectively holds `medical`, overrides included. Absent means none. */
  medicalCountryIds?: string[];
  /** Countries (within countryIds) where the user effectively holds `zakat_review` / `beneficiaries`; the review queue lists its kinds by these. Absent means none. */
  zakatReviewCountryIds?: string[];
  beneficiariesCountryIds?: string[];
  /** Countries (within countryIds) where the user effectively holds `export` / `records`. Absent means none. */
  exportCountryIds?: string[];
  recordsCountryIds?: string[];
  /** Countries (within countryIds) where the user holds `programs`; with any, the program list shows every program. */
  programsCountryIds?: string[];
  /** Countries (within countryIds) where the user holds `approve_applications`, `assistance_log` or `ledger_record_spend`: read-only program readers (active programs of these countries). */
  programReadCountryIds?: string[];
  /** Holds `users` in an open country. Absent means no: the users routes then apply the limits of `staff_accounts`. */
  managesUsers?: boolean;
  /** The role this request acts under (PermissionGuard), written to every audit row as `acting_role`. */
  actingRole?: string;
};

/**
 * Run fn in a transaction with the session scope (user, request, countries) set
 * transaction-locally, so RLS and the audit trigger see it and nothing leaks across
 * pooled connections.
 */
export async function withTxOn<T>(db: Kysely<DB>, ctx: RequestCtx, fn: (tx: Kysely<DB>) => Promise<T>): Promise<T> {
  return db.transaction().execute(async (tx) => {
    await sql`select set_config('app.user_id', ${ctx.userId}, true),
                     set_config('app.request_id', ${ctx.requestId}, true),
                     set_config('app.country_ids', ${ctx.countryIds.join(',')}, true),
                     set_config('app.medical_country_ids', ${(ctx.medicalCountryIds ?? []).filter((c) => ctx.countryIds.includes(c)).join(',')}, true),
                     set_config('app.acting_role', ${ctx.actingRole ?? ''}, true)`.execute(tx);
    return fn(tx);
  });
}

let bound: Kysely<DB> | undefined;
/** Called by PlatformModule so feature code can use the two-argument withTx. */
export function bindDb(db: Kysely<DB>): void {
  bound = db;
}

export function withTx<T>(ctx: RequestCtx, fn: (tx: Kysely<DB>) => Promise<T>): Promise<T> {
  const open = requestTx.getStore();
  if (open) return fn(open); // inside an @Idempotent request: reuse its transaction
  if (!bound) throw new Error('Database not bound; PlatformModule not initialised');
  return withTxOn(bound, ctx, fn);
}

// The transaction opened by IdempotencyInterceptor, visible to withTx() calls made while the
// handler runs, so the business write and the stored response commit (or roll back) together.
const requestTx = new AsyncLocalStorage<Kysely<DB>>();

export function runInRequestTx<T>(db: Kysely<DB>, ctx: RequestCtx, fn: (tx: Kysely<DB>) => Promise<T>): Promise<T> {
  return withTxOn(db, ctx, (tx) => requestTx.run(tx, () => fn(tx)));
}
