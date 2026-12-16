import { sql, type Kysely, type SelectQueryBuilder } from 'kysely';
import type { PgBoss } from 'pg-boss';
import { JOB_RETENTION_SECONDS, REPORT_REFRESH_QUEUE } from '@bms/shared';
import type { DB } from '../../platform/db';
import { logWarn } from '../../platform/log';
import { kyselyBossDb } from '../notify/notify.service';

/** The queue row the refresh job's foreign key points at; pg-boss keeps it in its own schema, which `DB` does not describe. */
interface BossQueueTables { 'pgboss.queue': { name: string } }

/**
 * Looks the refresh queue up with FOR KEY SHARE: the lock the job insert's foreign-key check takes at commit, taken now, so a
 * concurrent delete (or key change) of the queue row waits for this transaction instead of failing it after the send.
 */
export function queueLookup(tx: Kysely<DB>): SelectQueryBuilder<BossQueueTables, 'pgboss.queue', { name: string }> {
  return (tx as unknown as Kysely<BossQueueTables>).selectFrom('pgboss.queue').select('name').where('name', '=', REPORT_REFRESH_QUEUE).forKeyShare();
}

/**
 * Marks the dashboard snapshots stale and queues a refresh, both in the caller's transaction: they commit with the change
 * that made the figures stale, or not at all. The queue is `stately` with one key, so while a refresh waits this inserts no
 * second job (that one will do). Callers inject PG_BOSS themselves.
 *
 * The send is not fatal: the change itself must commit even when the queue is missing or the send fails. The snapshots stay
 * marked stale and the worker's 15-minute run refreshes them. The send runs inside a savepoint so a failed statement cannot
 * leave the caller's transaction aborted.
 */
export async function markDirtyAndRefresh(tx: Kysely<DB>, boss: PgBoss): Promise<void> {
  await sql`select app.report_mark_dirty()`.execute(tx);
  await sql`savepoint report_refresh_send`.execute(tx);
  try {
    // pg-boss caches queue names and the job table's foreign key to the queue is checked at commit, which no savepoint can
    // undo: look the queue up in this transaction first, so a missing queue is a skipped send and not a failed close.
    const exists = (await queueLookup(tx).execute()).length > 0;
    if (!exists) throw new Error('queue does not exist');
    await boss.send(REPORT_REFRESH_QUEUE, {}, { db: kyselyBossDb(tx), singletonKey: 'all', deleteAfterSeconds: JOB_RETENTION_SECONDS });
    await sql`release savepoint report_refresh_send`.execute(tx);
  } catch (e) {
    await sql`rollback to savepoint report_refresh_send`.execute(tx);
    await sql`release savepoint report_refresh_send`.execute(tx);
    logWarn('reporting.refresh_send_failed', { queue: REPORT_REFRESH_QUEUE, reason: String((e as Error).message).slice(0, 120) });
  }
}
