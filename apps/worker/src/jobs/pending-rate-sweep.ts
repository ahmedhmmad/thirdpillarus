import { sql, type Kysely } from 'kysely';
import type { PendingRateSweepJob } from '@bms/shared';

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
