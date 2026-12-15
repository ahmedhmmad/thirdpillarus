import { sql, type Kysely } from 'kysely';
import type { PgBoss } from 'pg-boss';
import { JOB_RETENTION_SECONDS, REPORT_REFRESH_QUEUE, todayIn } from '@bms/shared';

/** A refresh slower than this logs `"warn":"slow"`. */
export const SLOW_REFRESH_MS = 10_000;

/** One refresh job at a time covers every country; a send while one waits is dropped (stately queue, one key). */
const SEND_OPTIONS = { singletonKey: 'all', deleteAfterSeconds: JOB_RETENTION_SECONDS } as const;

export interface RefreshResult {
  countries: number;
  ms: number;
  /** another run was queued because something was marked dirty after this one began */
  again: boolean;
  /** countries that could not be refreshed; the handler fails the job so it retries and, if it keeps failing, alerts */
  failed: number;
}

/**
 * Refreshes the standard-period snapshots of every country, each in its own transaction so one failing country does not
 * stop the others. The run records its start and end in report_refresh_state; when end() says something was marked
 * dirty since the start, it queues one more run, so a change made during a run is never lost.
 * Logs one JSON line (no names, no figures, no alert key) with counts and timing.
 */
export async function runReportRefresh(
  db: Kysely<any>, // eslint-disable-line @typescript-eslint/no-explicit-any
  boss: PgBoss,
  now: Date,
): Promise<RefreshResult> {
  const t0 = Date.now();
  await sql`select app.report_refresh_begin()`.execute(db);
  const countries = (await sql<{ id: string; code: string; time_zone: string }>`select id, code, time_zone from countries order by code`.execute(db)).rows;
  const errors: string[] = [];
  for (const c of countries) {
    try {
      const today = todayIn(c.time_zone, now);
      await db.transaction().execute(async (tx) => {
        await sql`select app.report_refresh(${c.id}::uuid, ${today}::date)`.execute(tx);
      });
    } catch (e) {
      errors.push(`${c.code}: ${(e as Error).message}`.slice(0, 200));
    }
  }
  const again = (await sql<{ again: boolean }>`select app.report_refresh_end(${errors.length ? errors.join('; ').slice(0, 500) : null}) as again`.execute(db)).rows[0]!.again;
  if (again) await boss.send(REPORT_REFRESH_QUEUE, {}, SEND_OPTIONS);
  const ms = Date.now() - t0;
  console.log(JSON.stringify({ event: 'reporting.refresh', countries: countries.length, ms, ok: errors.length === 0, ...(ms > SLOW_REFRESH_MS ? { warn: 'slow' } : {}) }));
  return { countries: countries.length, ms, again, failed: errors.length };
}

/** Marks the snapshots stale and queues a refresh (one waiting job at most). For the worker's own triggers. */
export async function markDirtyAndRefreshWorker(
  db: Kysely<any>, // eslint-disable-line @typescript-eslint/no-explicit-any
  boss: PgBoss,
): Promise<void> {
  await sql`select app.report_mark_dirty()`.execute(db);
  await boss.send(REPORT_REFRESH_QUEUE, {}, SEND_OPTIONS);
}
