import { PgBoss, type Job, type JobWithMetadata } from 'pg-boss';
import pg from 'pg';
import { sql, type Kysely } from 'kysely';
import {
  AUDIT_EXPORT_QUEUE, CONSENT_MIGRATION_QUEUE, EMAIL_SEND_QUEUE, FIELD_PACKAGE_PURGE_QUEUE, IMPORT_COMMIT_QUEUE, INBOUND_MEDIA_QUEUE, INVITATION_EXPIRY_QUEUE, JOB_RETENTION_SECONDS, MESSAGING_DISPATCH_QUEUE, MESSAGING_FALLBACK_QUEUE, MESSAGING_RECONCILE_QUEUE, MESSAGING_SYNC_QUEUE, MISUSE_CHECK_QUEUE, PENDING_RATE_SWEEP_QUEUE, PROGRAM_SUGGESTIONS_QUEUE, PUBLIC_DRAFT_EXPIRY_QUEUE, RATES_FEED_QUEUE, REPORT_PDF_QUEUE, OUTSIDE_AID_REVIEW_QUEUE, RETAG_NIGHTLY_QUEUE, REPORT_PDF_QUEUE_OPTIONS, REPORT_REFRESH_QUEUE, REPORT_REFRESH_QUEUE_OPTIONS, REPORT_SWEEP_QUEUE, SEND_HOUSEHOLD_QUEUE, ZAKAT_RECHECK_QUEUE, pendingRateSweepKey,
  type ConsentMigrationJob, type ImportCommitJob, type InboundMediaJob, type PendingRateSweepJob, type ZakatRecheckJob,
} from '@bms/shared';
import type { ActiveConfig, TwilioPort } from '@bms/messaging';
import { jsonAlert, type AlertHook, type EmailSender } from './email-ports';
import { exportAuditDay, type ObjectStore } from './jobs/audit-export';
import { fallbackCheck } from './jobs/fallback-check';
import { copyInboundMedia } from './jobs/inbound-media';
import { runFieldPackagePurge } from './jobs/field-package-purge';
import { runConsentMigration } from './jobs/consent-migration';
import { commitImport, markImportFailed } from './jobs/import-commit';
import { runMessagingSync } from './jobs/messaging-sync';
import { runMisuseCheck } from './jobs/misuse-check';
import { runPendingRateSweep } from './jobs/pending-rate-sweep';
import { runRatesFeed } from './jobs/rates-feed';
import type { LinkResolver } from './messaging/link';
import { runInvitationExpiry } from './jobs/invitation-expiry';
import { ERASURE_NIGHTLY_QUEUE, runErasureNightly } from './jobs/erasure-nightly';
import { runPublicDraftExpiry } from './jobs/public-draft-expiry';
import { HOME_MATCH_NIGHTLY_QUEUE, runHomeMatchNightly } from './jobs/home-match-nightly';
import { runOutsideAidReviewNightly } from './jobs/outside-aid-review-nightly';
import { runProgramSuggestionsNightly } from './jobs/program-suggestions-nightly';
import { reconcileMessages } from './jobs/reconcile-messages';
import { runReportPdf, type PdfFileStore, type ReportPdfJob } from './jobs/report-pdf';
import { runReportRefresh } from './jobs/report-refresh';
import { runReportSweep } from './jobs/report-sweep';
import { runRetagNightly } from './jobs/retag-nightly';
import { runScheduleNightly, SCHEDULE_NIGHTLY_QUEUE } from './jobs/schedule-nightly';
import { sendEmail } from './jobs/send-email';
import { dispatchDue, sendHouseholdMessage, sweepStuckProcessing } from './jobs/send-household-message';
import { markExpiredForReview, recheck } from './jobs/zakat-recheck';
import { renderPdf } from './pdf/render-pdf';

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
 *
 * Why the grant lives here and not in a db/migrations file: the pgboss schema is created and
 * versioned by pg-boss itself on boss.start(), after migrations have run, so it does not exist
 * at migration time. The grant is idempotent and deliberately minimal: what pg-boss's send()
 * needs to insert a job on the caller's connection (INSERT on job_common, the table every non-partitioned queue's jobs live in, SELECT on its id
 * for RETURNING, and read-only SELECT on the queue table, which its insert statement joins for
 * the queue's retry/expiry defaults) and nothing on any other pgboss table. Verified by tests.
 */
export async function startBoss(boss: PgBoss, connectionString: string): Promise<void> {
  boss.on('error', (e: Error) => console.error(`pg-boss error: ${e.message}`));
  await boss.start();
  await boss.createQueue(EMAIL_SEND_QUEUE, {
    retryLimit: 5, retryDelay: 30, retryBackoff: true, expireInSeconds: 300, deleteAfterSeconds: JOB_RETENTION_SECONDS,
  });
  await boss.createQueue(AUDIT_EXPORT_QUEUE, { retryLimit: 3, retryDelay: 300, expireInSeconds: 900, deleteAfterSeconds: JOB_RETENTION_SECONDS });
  await boss.createQueue(ZAKAT_RECHECK_QUEUE, { retryLimit: 3, retryDelay: 300, expireInSeconds: 1800, deleteAfterSeconds: JOB_RETENTION_SECONDS });
  await boss.createQueue(IMPORT_COMMIT_QUEUE, { retryLimit: 3, retryDelay: 60, retryBackoff: true, expireInSeconds: 3600, deleteAfterSeconds: JOB_RETENTION_SECONDS });
  // one authorized legacy consent migration batch; the function is idempotent, so a retry adds nothing
  await boss.createQueue(CONSENT_MIGRATION_QUEUE, { retryLimit: 3, retryDelay: 60, retryBackoff: true, expireInSeconds: 3600, deleteAfterSeconds: JOB_RETENTION_SECONDS });
  // stately: at most one waiting sweep per currency (singleton key), so a burst of rate confirmations queues one sweep.
  await boss.createQueue(PENDING_RATE_SWEEP_QUEUE, {
    policy: 'stately', retryLimit: 3, retryDelay: 60, retryBackoff: true, expireInSeconds: 900, deleteAfterSeconds: JOB_RETENTION_SECONDS,
  });
  // stately: one waiting refresh at most (singleton key 'all'), and a send while one runs queues the follow-up run.
  await boss.createQueue(REPORT_REFRESH_QUEUE, { ...REPORT_REFRESH_QUEUE_OPTIONS });
  // one PDF at a time is the worker's concern (localConcurrency); the queue itself retries a thrown attempt twice, 30 s apart (call 16).
  await boss.createQueue(REPORT_PDF_QUEUE, { ...REPORT_PDF_QUEUE_OPTIONS });
  await boss.createQueue(REPORT_SWEEP_QUEUE, { retryLimit: 1, retryDelay: 30, expireInSeconds: 240, deleteAfterSeconds: JOB_RETENTION_SECONDS });
  await boss.createQueue(FIELD_PACKAGE_PURGE_QUEUE, { retryLimit: 1, retryDelay: 60, expireInSeconds: 300, deleteAfterSeconds: JOB_RETENTION_SECONDS });
  await boss.createQueue(PUBLIC_DRAFT_EXPIRY_QUEUE, { retryLimit: 1, retryDelay: 300, expireInSeconds: 300, deleteAfterSeconds: JOB_RETENTION_SECONDS });
  await boss.createQueue(RETAG_NIGHTLY_QUEUE, { retryLimit: 1, retryDelay: 600, expireInSeconds: 3600, deleteAfterSeconds: JOB_RETENTION_SECONDS });
  // no retry: what is left is taken up the next night, and a failure reaches the failed-job alert
  await boss.createQueue(ERASURE_NIGHTLY_QUEUE, { retryLimit: 0, expireInSeconds: 3600, deleteAfterSeconds: JOB_RETENTION_SECONDS });
  await boss.createQueue(HOME_MATCH_NIGHTLY_QUEUE, { retryLimit: 1, retryDelay: 300, expireInSeconds: 1800, deleteAfterSeconds: JOB_RETENTION_SECONDS });
  await boss.createQueue(SCHEDULE_NIGHTLY_QUEUE, { retryLimit: 2, retryDelay: 600, expireInSeconds: 1800, deleteAfterSeconds: JOB_RETENTION_SECONDS });
  await boss.createQueue(OUTSIDE_AID_REVIEW_QUEUE, { retryLimit: 1, retryDelay: 300, expireInSeconds: 300, deleteAfterSeconds: JOB_RETENTION_SECONDS });
  await boss.createQueue(PROGRAM_SUGGESTIONS_QUEUE, { retryLimit: 1, retryDelay: 600, expireInSeconds: 3600, deleteAfterSeconds: JOB_RETENTION_SECONDS });
  await boss.createQueue(INVITATION_EXPIRY_QUEUE, { retryLimit: 1, retryDelay: 300, expireInSeconds: 300, deleteAfterSeconds: JOB_RETENTION_SECONDS });
  // a run that fails is simply run again at the next tick: the check looks back a day
  await boss.createQueue(MISUSE_CHECK_QUEUE, { retryLimit: 0, expireInSeconds: 840, deleteAfterSeconds: JOB_RETENTION_SECONDS });
  await boss.createQueue(RATES_FEED_QUEUE, { retryLimit: 1, retryDelay: 600, expireInSeconds: 300, deleteAfterSeconds: JOB_RETENTION_SECONDS });
  await boss.createQueue(MESSAGING_SYNC_QUEUE, { retryLimit: 2, retryDelay: 300, expireInSeconds: 300, deleteAfterSeconds: JOB_RETENTION_SECONDS });
  // One family message per job. pg-boss retries only a job that throws, and the handler throws only for a refusal Twilio says created nothing (429, 503): retry 3 times, 60 s apart, doubling.
  await boss.createQueue(SEND_HOUSEHOLD_QUEUE, { retryLimit: 3, retryDelay: 60, retryBackoff: true, expireInSeconds: 300, deleteAfterSeconds: JOB_RETENTION_SECONDS });
  await boss.createQueue(MESSAGING_DISPATCH_QUEUE, { retryLimit: 1, expireInSeconds: 120, deleteAfterSeconds: JOB_RETENTION_SECONDS });
  // Looking for what Twilio holds (every 10 min) and the SMS fallback (every 15 min): a run that fails is simply run again at the next tick.
  await boss.createQueue(MESSAGING_RECONCILE_QUEUE, { retryLimit: 0, expireInSeconds: 540, deleteAfterSeconds: JOB_RETENTION_SECONDS });
  await boss.createQueue(MESSAGING_FALLBACK_QUEUE, { retryLimit: 0, expireInSeconds: 840, deleteAfterSeconds: JOB_RETENTION_SECONDS });
  // Reply attachments: a throw (S3 or Twilio down) retries; what is already recorded is skipped, so a retry only finishes the deletes.
  await boss.createQueue(INBOUND_MEDIA_QUEUE, { retryLimit: 5, retryDelay: 60, retryBackoff: true, expireInSeconds: 300, deleteAfterSeconds: JOB_RETENTION_SECONDS });
  await boss.createQueue(FAILED_WATCH_QUEUE, { retryLimit: 1, expireInSeconds: 120, deleteAfterSeconds: JOB_RETENTION_SECONDS });
  const c = new pg.Client({ connectionString });
  await c.connect();
  try {
    await c.query(`
      do $$ begin
        if exists (select 1 from pg_roles where rolname = 'app_api') then
          grant usage on schema pgboss to app_api;
          revoke all on all tables in schema pgboss from app_api;
          grant insert on pgboss.job_common to app_api;
          grant select (id) on pgboss.job_common to app_api;
          grant select on pgboss.queue to app_api;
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
  /** The files bucket the PDF exports are written to. Without it the PDF queue is not worked (tests that do not need it). */
  files?: PdfFileStore;
  alert: AlertHook;
  /** The active Twilio set and the client. Without it the daily messaging sync is neither scheduled nor worked (tests that do not need it). */
  messaging?: {
    config: { current(): Promise<ActiveConfig> };
    twilio: TwilioPort;
    /** The port family messages are SENT through. The fake unless TWILIO_MODE=live (main.ts); without it the send queue is not worked and nothing is ever sent. */
    sender?: TwilioPort;
    /** Staging: the only numbers messages may go to (main.ts, MESSAGING_ALLOWED_RECIPIENTS). */
    allowedRecipients?: ReadonlySet<string> | null;
  };
  /** The public URL of the app: links in staff emails and Twilio's status callback. */
  baseUrl?: string;
  /** Unseals the token behind a message's `linkRef` (needs ID_NUMBER_KEY_ID); absent, a message with a link waits. */
  links?: LinkResolver;
  /** Open Exchange Rates app id for the daily rates feed (OXR_APP_ID). Absent: the feed logs rates_feed.off. */
  oxrAppId?: string;
  /** The fetch the rates feed uses (tests inject one). */
  fetch?: typeof fetch;
  now?: () => Date;
}

/** The watch runs every 5 minutes; older than this means it has stopped. */
export const WATCH_STALE_MINUTES = 15;

/**
 * Finds jobs pg-boss has marked `failed` in ANY queue (retries exhausted, including expiry and
 * crashes, which never reach a handler's catch, and this watch's own job) that have not been
 * alerted yet, and alerts once per job. The ledger is app.failed_job_alerts. Every successful
 * run bumps the heartbeat so a dead watch is noticed (see checkWatchHeartbeat and /health).
 */
export async function watchFailedJobs(boss: PgBoss, db: Kysely<any>, alert: AlertHook = jsonAlert): Promise<number> { // eslint-disable-line @typescript-eslint/no-explicit-any
  const failed = (
    await boss.getDb().executeSql(
      `select id, name from pgboss.job where state = 'failed' and completed_on > now() - interval '14 days'`,
    )
  ).rows as Array<{ id: string; name: string }>;
  let fresh: Array<{ job_id: string; queue: string }> = [];
  if (failed.length) {
    fresh = (
      await sql<{ job_id: string; queue: string }>`
        insert into app.failed_job_alerts (job_id, queue)
        select * from unnest(${failed.map((f) => f.id)}::uuid[], ${failed.map((f) => f.name)}::text[])
        on conflict (job_id) do nothing
        returning job_id, queue`.execute(db)
    ).rows;
  }
  for (const r of fresh) await alert({ alert: 'job_failed', queue: r.queue, jobId: r.job_id });
  await sql`insert into app.job_watch_heartbeat (id, last_run) values (true, now())
           on conflict (id) do update set last_run = excluded.last_run`.execute(db);
  return fresh.length;
}

/** On startup: if a heartbeat exists but is older than 15 minutes, the watch had stopped. */
export async function checkWatchHeartbeat(db: Kysely<any>, alert: AlertHook = jsonAlert): Promise<boolean> { // eslint-disable-line @typescript-eslint/no-explicit-any
  const r = await sql<{ stale: boolean }>`
    select last_run < now() - make_interval(mins => ${WATCH_STALE_MINUTES}) as stale from app.job_watch_heartbeat`.execute(db);
  const stale = r.rows[0]?.stale === true;
  if (stale) await alert({ alert: 'watch_stale', detail: `jobs.failed-watch has not run for over ${WATCH_STALE_MINUTES} minutes` });
  return stale;
}

const need = (v: string | undefined): string => {
  if (!v) throw new Error('baseUrl (APP_BASE_URL) is required for the links in staff emails');
  return v;
};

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
  await boss.schedule(ZAKAT_RECHECK_QUEUE, '30 3 * * *', { countryId: null, reason: 'daily' } satisfies ZakatRecheckJob, { tz: 'UTC' });
  await boss.work<ZakatRecheckJob>(ZAKAT_RECHECK_QUEUE, async (batch) => {
    for (const job of batch) {
      await recheck(
        {
          jobId: job.id,
          db: deps.db,
          baseUrl: need(deps.baseUrl),
          enqueueEmail: async (outboxId) => {
            await boss.send(EMAIL_SEND_QUEUE, { outboxId }, { deleteAfterSeconds: JOB_RETENTION_SECONDS });
          },
        },
        job.data,
      );
      if (job.data.reason === 'daily') await markExpiredForReview(deps);
    }
  });
  await boss.work<ImportCommitJob>(IMPORT_COMMIT_QUEUE, { includeMetadata: true }, async (batch) => {
    for (const job of batch as Array<JobWithMetadata<ImportCommitJob>>) {
      try {
        await commitImport({ db: deps.db }, job.data.batchId);
      } catch (e) {
        // the last retry: show the batch as failed (the user can commit again), and let pg-boss record the failure too
        if (job.retryCount >= job.retryLimit) await markImportFailed({ db: deps.db }, job.data.batchId);
        throw e;
      }
    }
  });
  await boss.work<ConsentMigrationJob>(CONSENT_MIGRATION_QUEUE, async (batch) => {
    for (const job of batch) await runConsentMigration({ db: deps.db }, job.data.batchId);
  });
  // Daily at 02:30 UTC over every currency; the API also queues a sweep per currency when Finance confirms rates.
  await boss.schedule(PENDING_RATE_SWEEP_QUEUE, '30 2 * * *', { currency: null } satisfies PendingRateSweepJob, { tz: 'UTC', singletonKey: pendingRateSweepKey(null) });
  await boss.work<PendingRateSweepJob>(PENDING_RATE_SWEEP_QUEUE, async (batch) => {
    for (const job of batch) await runPendingRateSweep({ db: deps.db }, boss, job.data);
  });
  // Dashboard snapshots every 15 minutes, and on demand when something marks them dirty.
  await boss.schedule(REPORT_REFRESH_QUEUE, '*/15 * * * *', {}, { tz: 'UTC', singletonKey: 'all' });
  await boss.work(REPORT_REFRESH_QUEUE, async () => {
    const r = await runReportRefresh(deps.db, boss, now());
    if (r.failed > 0) throw new Error(`report refresh failed for ${r.failed} countries`);
  });
  // PDF exports: one at a time (Chromium is heavy), retried by pg-boss; the handler sees retryCount through includeMetadata.
  const log = (line: Record<string, unknown>): void => console.log(JSON.stringify(line));
  if (deps.files) {
    const files = deps.files;
    await boss.work<ReportPdfJob['data']>(REPORT_PDF_QUEUE, { includeMetadata: true, localConcurrency: 1 }, async (batch) => {
      for (const job of batch as Array<JobWithMetadata<ReportPdfJob['data']>>) {
        await runReportPdf({ db: deps.db, s3: files, render: renderPdf, now, log }, { data: job.data, retryCount: job.retryCount, retryLimit: job.retryLimit });
      }
    });
  }
  await boss.schedule(REPORT_SWEEP_QUEUE, '*/5 * * * *', {}, { tz: 'UTC' });
  await boss.work(REPORT_SWEEP_QUEUE, async () => {
    await runReportSweep({ db: deps.db, boss, now, log });
  });
  await boss.schedule(FIELD_PACKAGE_PURGE_QUEUE, '10 * * * *', null, { tz: 'UTC' });
  await boss.work(FIELD_PACKAGE_PURGE_QUEUE, async () => {
    await runFieldPackagePurge(deps.db, log);
  });
  // Daily at 02:00 UTC: automatic tags move with the date (ages, months since evacuation).
  await boss.schedule(RETAG_NIGHTLY_QUEUE, '0 2 * * *', null, { tz: 'UTC' });
  await boss.work(RETAG_NIGHTLY_QUEUE, async () => {
    await runRetagNightly(deps.db, log, now());
  });
  // Daily at 03:15 UTC: public application drafts 7 days past their last save.
  await boss.schedule(PUBLIC_DRAFT_EXPIRY_QUEUE, '15 3 * * *', null, { tz: 'UTC' });
  await boss.work(PUBLIC_DRAFT_EXPIRY_QUEUE, async () => {
    await runPublicDraftExpiry(deps.db, log);
  });
  // Daily at 22:00 UTC: families whose personal data is to be deleted, and what is too old to keep. Before the 00:15 audit export, so that
  // the same night's file holds the entries a restore replays (infra/scripts/restore-drill.md).
  await boss.schedule(ERASURE_NIGHTLY_QUEUE, '0 22 * * *', null, { tz: 'UTC' });
  await boss.work(ERASURE_NIGHTLY_QUEUE, async () => {
    await runErasureNightly({ db: deps.db, files: deps.files, messaging: deps.messaging, log });
  });
  // Daily at 03:25 UTC: possible same home, every household's address against the others of its country.
  await boss.schedule(HOME_MATCH_NIGHTLY_QUEUE, '25 3 * * *', null, { tz: 'UTC' });
  await boss.work(HOME_MATCH_NIGHTLY_QUEUE, async () => {
    await runHomeMatchNightly(deps.db, log);
  });
  // Daily at 03:30 UTC (after midnight in every country): the distributions program schedules make due, always as Pending.
  await boss.schedule(SCHEDULE_NIGHTLY_QUEUE, '30 3 * * *', null, { tz: 'UTC' });
  await boss.work(SCHEDULE_NIGHTLY_QUEUE, async () => {
    await runScheduleNightly(deps.db, log, now());
  });
  // Daily at 03:35 UTC (after midnight in every country served): outside aid reviews due within 30 days.
  await boss.schedule(OUTSIDE_AID_REVIEW_QUEUE, '35 3 * * *', null, { tz: 'UTC' });
  await boss.work(OUTSIDE_AID_REVIEW_QUEUE, async () => {
    await runOutsideAidReviewNightly(deps.db, log, now());
  });
  // Daily at 03:45 UTC, after the 02:00 retag (its rules read tags): families that newly match a program.
  await boss.schedule(PROGRAM_SUGGESTIONS_QUEUE, '45 3 * * *', null, { tz: 'UTC' });
  await boss.work(PROGRAM_SUGGESTIONS_QUEUE, async () => {
    await runProgramSuggestionsNightly(deps.db, log);
  });
  // Daily at 03:20 UTC: invitations past their expiry date.
  await boss.schedule(INVITATION_EXPIRY_QUEUE, '20 3 * * *', null, { tz: 'UTC' });
  await boss.work(INVITATION_EXPIRY_QUEUE, async () => {
    await runInvitationExpiry(deps.db, log);
  });
  // Every 15 minutes: people who opened, exported or showed unusually many records; the other System Admins are told.
  await boss.schedule(MISUSE_CHECK_QUEUE, '*/15 * * * *', null, { tz: 'UTC' });
  await boss.work(MISUSE_CHECK_QUEUE, async () => {
    await runMisuseCheck({
      db: deps.db, log, now, baseUrl: need(deps.baseUrl),
      enqueueEmail: async (outboxId) => {
        await boss.send(EMAIL_SEND_QUEUE, { outboxId }, { deleteAfterSeconds: JOB_RETENTION_SECONDS });
      },
    });
  });
  // Daily at 06:30 UTC: propose the day's FX and metal rates (Finance confirms). Without OXR_APP_ID the run only logs rates_feed.off.
  await boss.schedule(RATES_FEED_QUEUE, '30 6 * * *', null, { tz: 'UTC' });
  await boss.work(RATES_FEED_QUEUE, async () => {
    await runRatesFeed({ db: deps.db, appId: deps.oxrAppId, fetch: deps.fetch ?? fetch, log });
  });
  if (deps.messaging) {
    const messaging = deps.messaging;
    await boss.schedule(MESSAGING_SYNC_QUEUE, '45 3 * * *', null, { tz: 'UTC' });
    await boss.work(MESSAGING_SYNC_QUEUE, async () => {
      await runMessagingSync({ db: deps.db, config: messaging.config, twilio: messaging.twilio, log });
    });
    // Media is read from and deleted in Twilio with the same client as the sync (never the send fake): the attachments are really there.
    if (deps.files) {
      const store = deps.files;
      await boss.work<InboundMediaJob>(INBOUND_MEDIA_QUEUE, async (batch) => {
        for (const job of batch) await copyInboundMedia({ db: deps.db, config: messaging.config, twilio: messaging.twilio, store, log }, job.data);
      });
    }
    if (messaging.sender) {
      const twilio = messaging.sender;
      await boss.work<{ outboxId: string }>(SEND_HOUSEHOLD_QUEUE, async (batch) => {
        for (const job of batch) {
          await sendHouseholdMessage({ db: deps.db, config: messaging.config, twilio, baseUrl: need(deps.baseUrl), log, now, links: deps.links, allowedRecipients: messaging.allowedRecipients }, job.data.outboxId);
        }
      });
      // Every minute: rows that waited (quiet hours, hourly cap, pause) are handed to the send queue when they are due, and a row stuck without a SID is set aside.
      await boss.schedule(MESSAGING_DISPATCH_QUEUE, '* * * * *', null, { tz: 'UTC' });
      await boss.work(MESSAGING_DISPATCH_QUEUE, async () => {
        await sweepStuckProcessing(deps.db, log);
        await dispatchDue(deps.db, async (outboxId) => {
          await boss.send(SEND_HOUSEHOLD_QUEUE, { outboxId }, { singletonKey: outboxId, singletonSeconds: 120, deleteAfterSeconds: JOB_RETENTION_SECONDS });
        }, 200, async (outboxId) => {
          await boss.send(EMAIL_SEND_QUEUE, { outboxId }, { singletonKey: outboxId, singletonSeconds: 120, deleteAfterSeconds: JOB_RETENTION_SECONDS });
        });
      });
      // The same port the messages went out through, so the SIDs it knows are the ones looked up.
      await boss.schedule(MESSAGING_RECONCILE_QUEUE, '*/10 * * * *', null, { tz: 'UTC' });
      await boss.work(MESSAGING_RECONCILE_QUEUE, async () => {
        await reconcileMessages({ db: deps.db, config: messaging.config, twilio, log, now });
      });
      await boss.schedule(MESSAGING_FALLBACK_QUEUE, '*/15 * * * *', null, { tz: 'UTC' });
      await boss.work(MESSAGING_FALLBACK_QUEUE, async () => {
        await fallbackCheck({
          db: deps.db, config: messaging.config, twilio, log,
          enqueue: async (outboxId) => {
            await boss.send(SEND_HOUSEHOLD_QUEUE, { outboxId }, { singletonKey: outboxId, singletonSeconds: 120, deleteAfterSeconds: JOB_RETENTION_SECONDS });
          },
        });
      });
    }
  }
  await boss.schedule(FAILED_WATCH_QUEUE, '*/5 * * * *', null, { tz: 'UTC' });
  await boss.work(FAILED_WATCH_QUEUE, async () => {
    await watchFailedJobs(boss, deps.db, deps.alert);
  });
}

export type { Job };
