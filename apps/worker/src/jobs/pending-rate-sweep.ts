import { sql, type Kysely } from 'kysely';
import type { PgBoss } from 'pg-boss';
import type { PendingRateSweepJob } from '@bms/shared';
import { markDirtyAndRefreshWorker } from './report-refresh';

export interface SweepDeps {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  db: Kysely<any>;
}

/**
 * Resolves the pending_rate flag of every event in the currency (every currency when null) that a confirmed rate on or
 * before its date now covers: the USD value is set once, by rate id and value, and an event_resolutions row with no user
 * (the system) is written. All of it is app.sweep_pending_rates (migration 0034), the worker's only access to events.
 * Returns the number of events resolved.
 */
export async function sweepPendingRates(deps: SweepDeps, input: PendingRateSweepJob): Promise<number> {
  const r = await sql<{ n: number }>`select app.sweep_pending_rates(${input.currency}::char(3)) as n`.execute(deps.db);
  return r.rows[0]!.n;
}

/**
 * The sweep job: resolved events change the USD figures, so when any were resolved the dashboard snapshots are marked
 * stale and a refresh is queued. A sweep that resolves none does neither.
 */
export async function runPendingRateSweep(deps: SweepDeps, boss: PgBoss, input: PendingRateSweepJob): Promise<number> {
  const n = await sweepPendingRates(deps, input);
  if (n > 0) await markDirtyAndRefreshWorker(deps.db, boss);
  return n;
}
