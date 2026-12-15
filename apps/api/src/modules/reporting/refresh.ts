import { sql, type Kysely } from 'kysely';
import type { PgBoss } from 'pg-boss';
import { JOB_RETENTION_SECONDS, REPORT_REFRESH_QUEUE } from '@bms/shared';
import type { DB } from '../../platform/db';
import { kyselyBossDb } from '../notify/notify.service';

/**
 * Marks the dashboard snapshots stale and queues a refresh, both in the caller's transaction: they commit with the change
 * that made the figures stale, or not at all. The queue is `stately` with one key, so while a refresh waits this inserts no
 * second job (that one will do). Callers inject PG_BOSS themselves.
 */
export async function markDirtyAndRefresh(tx: Kysely<DB>, boss: PgBoss): Promise<void> {
  await sql`select app.report_mark_dirty()`.execute(tx);
  await boss.send(REPORT_REFRESH_QUEUE, {}, { db: kyselyBossDb(tx), singletonKey: 'all', deleteAfterSeconds: JOB_RETENTION_SECONDS });
}
