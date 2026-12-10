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
  const c = new pg.Client({ connectionString });
  await c.connect();
  try {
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

/** Last-retry failure: log at error level and fire the alert hook, then let pg-boss mark it failed. */
async function onFailure(job: JobWithMetadata<unknown>, e: unknown, alert: AlertHook): Promise<void> {
  if (job.retryCount < job.retryLimit) return; // will be retried
  const detail = `job ${job.name}/${job.id} failed after its last retry: ${(e as Error).message}`;
  console.error(detail);
  await alert({ kind: 'job_failed', detail, jobId: job.id });
}

export async function registerJobs(boss: PgBoss, deps: WorkerDeps): Promise<void> {
  const now = deps.now ?? (() => new Date());
  await boss.work<{ outboxId: string }>(EMAIL_SEND_QUEUE, { includeMetadata: true }, async (batch) => {
    const jobs = batch as JobWithMetadata<{ outboxId: string }>[];
    for (const job of jobs) {
      try {
        await sendEmail(deps, job.data.outboxId);
      } catch (e) {
        await onFailure(job, e, deps.alert);
        throw e;
      }
    }
  });
  await boss.schedule(AUDIT_EXPORT_QUEUE, '15 0 * * *', null, { tz: 'UTC' });
  await boss.work(AUDIT_EXPORT_QUEUE, { includeMetadata: true }, async (batch) => {
    const jobs = batch as JobWithMetadata[];
    for (const job of jobs) {
      try {
        await exportAuditDay({ db: deps.db, s3: deps.s3, date: previousUtcDay(now()) });
      } catch (e) {
        await onFailure(job, e, deps.alert);
        throw e;
      }
    }
  });
}

export type { Job };
