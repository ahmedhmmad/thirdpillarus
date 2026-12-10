import { PgBoss, type Job, type JobWithMetadata } from 'pg-boss';
import pg from 'pg';
import type { Kysely } from 'kysely';
import { AUDIT_EXPORT_QUEUE, EMAIL_SEND_QUEUE, JOB_RETENTION_SECONDS } from '@bms/shared';
import type { AlertHook, EmailSender } from './email-ports';
import { exportAuditDay, type ObjectStore } from './jobs/audit-export';
import { sendEmail } from './jobs/send-email';

/** Connection budget: pg-boss gets 4 connections, the worker's own pool gets 4. */
export const BOSS_POOL_SIZE = 4;
export const WORKER_POOL_SIZE = 4;

export function createBoss(connectionString: string): PgBoss {
  return new PgBoss({ connectionString, max: BOSS_POOL_SIZE });
}

export const FAILED_WATCH_QUEUE = 'jobs.failed-watch';

export function previousUtcDay(now: Date): string {
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - 1));
  return d.toISOString().slice(0, 10);
}

/**
 * Starts pg-boss (creating or migrating its schema, so the connection needs schema rights),
 * creates the queues with 14-day retention, and lets app_api enqueue inside its own transactions.
 */
export async function startBoss(boss: PgBoss, connectionString: string): Promise<void> {
  boss.on('error', (e: Error) => console.error(`pg-boss error: ${e.message}`));
  await boss.start();
  await boss.createQueue(EMAIL_SEND_QUEUE, {
    retryLimit: 5, retryDelay: 30, retryBackoff: true, expireInSeconds: 300, deleteAfterSeconds: JOB_RETENTION_SECONDS,
  });
  await boss.createQueue(AUDIT_EXPORT_QUEUE, { retryLimit: 3, retryDelay: 300, expireInSeconds: 900, deleteAfterSeconds: JOB_RETENTION_SECONDS });
  await boss.createQueue(FAILED_WATCH_QUEUE, { retryLimit: 1, expireInSeconds: 120, deleteAfterSeconds: JOB_RETENTION_SECONDS });
  const c = new pg.Client({ connectionString });
  await c.connect();
  try {
    await c.query(`create table if not exists pgboss.bms_failed_alerts (job_id uuid primary key, queue text not null, alerted_at timestamptz not null default now())`);
    await c.query(`
      do $$ begin
        if exists (select 1 from pg_roles where rolname = 'app_api') then
          grant usage on schema pgboss to app_api;
          grant select, insert on all tables in schema pgboss to app_api;
          alter default privileges in schema pgboss grant select, insert on tables to app_api;
        end if;
      end $$`);
  } finally {
    await c.end();
  }
}

export interface WorkerDeps {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  db: Kysely<any>;
  sender: EmailSender;
  s3: ObjectStore;
  alert: AlertHook;
  now?: () => Date;
}

export interface AlertLogger {
  error(entry: Record<string, unknown>): void;
}
export const jsonLogger: AlertLogger = { error: (e) => console.error(JSON.stringify(e)) };

/**
 * Finds jobs pg-boss has marked `failed` (retries exhausted, including expiry and crashes, which
 * never reach a handler's catch) that have not been alerted yet, and alerts once per job.
 * Task 14 puts a CloudWatch alarm on the `"alert":"job_failed"` log pattern.
 */
export async function watchFailedJobs(
  boss: PgBoss,
  queues: string[] = [EMAIL_SEND_QUEUE, AUDIT_EXPORT_QUEUE],
  logger: AlertLogger = jsonLogger,
): Promise<number> {
  const { rows } = await boss.getDb().executeSql(
    `insert into pgboss.bms_failed_alerts (job_id, queue)
     select j.id, j.name from pgboss.job j
     where j.state = 'failed' and j.name = any($1::text[]) and j.completed_on > now() - interval '14 days'
     on conflict (job_id) do nothing
     returning job_id, queue`,
    [queues],
  );
  for (const r of rows as Array<{ job_id: string; queue: string }>) logger.error({ alert: 'job_failed', queue: r.queue, jobId: r.job_id });
  return rows.length;
}

export async function registerJobs(boss: PgBoss, deps: WorkerDeps): Promise<void> {
  const now = deps.now ?? (() => new Date());
  await boss.work<{ outboxId: string }>(EMAIL_SEND_QUEUE, async (jobs) => {
    for (const job of jobs) await sendEmail(deps, job.data.outboxId);
  });
  await boss.schedule(AUDIT_EXPORT_QUEUE, '15 0 * * *', null, { tz: 'UTC' });
  await boss.work(AUDIT_EXPORT_QUEUE, { includeMetadata: true }, async (batch) => {
    for (const job of batch as JobWithMetadata[]) {
      // The day comes from when the job was scheduled to run, so a late or retried run exports the same day.
      await exportAuditDay({ db: deps.db, s3: deps.s3, date: previousUtcDay(new Date(job.startAfter ?? job.createdOn ?? now())) });
    }
  });
  await boss.schedule(FAILED_WATCH_QUEUE, '*/5 * * * *', null, { tz: 'UTC' });
  await boss.work(FAILED_WATCH_QUEUE, async () => {
    await watchFailedJobs(boss);
  });
}

export type { Job };
