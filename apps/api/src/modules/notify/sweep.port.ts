import type { Kysely } from 'kysely';
import type { PendingRateSweepJob } from '@bms/shared';
import type { DB } from '../../platform/db';

export const SWEEP_ENQUEUE = Symbol('BMS_PENDING_RATE_SWEEP_ENQUEUE');
/** Queues the worker's pending-rate sweep inside the caller's transaction. Wired to NotifyService; absent in isolated module tests. */
export interface SweepEnqueue {
  enqueue(tx: Kysely<DB>, job: PendingRateSweepJob): Promise<void>;
}
