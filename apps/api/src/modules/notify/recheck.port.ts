import type { Kysely } from 'kysely';
import type { ZakatRecheckJob } from '@bms/shared';
import type { DB } from '../../platform/db';

export const RECHECK_ENQUEUE = Symbol('BMS_ZAKAT_RECHECK_ENQUEUE');
/** Queues the worker's zakat recheck inside the caller's transaction. Wired to NotifyService; absent in isolated module tests. */
export interface RecheckEnqueue {
  enqueue(tx: Kysely<DB>, job: ZakatRecheckJob): Promise<void>;
}
