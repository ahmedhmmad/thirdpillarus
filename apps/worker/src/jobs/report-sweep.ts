import { sql, type Kysely } from 'kysely';
import type { PgBoss } from 'pg-boss';
import { JOB_RETENTION_SECONDS, REPORT_PDF_QUEUE } from '@bms/shared';

export interface ReportSweepDeps {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  db: Kysely<any>;
  boss: Pick<PgBoss, 'send' | 'getJobById'>;
  now: () => Date;
  log: (line: Record<string, unknown>) => void;
}

export interface SweepResult { requeued: number; resent: number; failed: number; purged: number; pruned: number; errors: number }

/** pg-boss states of a job that will never run again: the export then needs a new job. */
const FINAL_STATES = new Set(['completed', 'failed', 'cancelled']);

interface SweepRow { id: string; action: 'requeue' | 'fail' | 'resend' | 'check_job'; status: string; attempt_count: number; job_id: string | null }

/**
 * The sweeper (call 16). The database says which exports are really stuck, judged by last activity (app.report_export_sweep_list);
 * this function does the sending, because only the worker can reach pg-boss.
 *  - running with no heartbeat for 3 minutes: released and given a new job (fewer than 3 attempts), else failed `pdf_failed`
 *  - queued for over 60 minutes: failed `pdf_failed`
 *  - queued with no job id, or whose job is missing or finished: one new job. Every send stamps last_attempt_at, which keeps the
 *    next sweep from sending again for 10 minutes.
 * A row that errors is counted in `errors`. Then it empties expired report_data and prunes old snapshot versions. One log line, counts only.
 */
export async function runReportSweep(deps: ReportSweepDeps): Promise<SweepResult> {
  const { db, boss } = deps;
  const r: SweepResult = { requeued: 0, resent: 0, failed: 0, purged: 0, pruned: 0, errors: 0 };
  const rows = (await sql<SweepRow>`select id, action, status, attempt_count, job_id from app.report_export_sweep_list()`.execute(db)).rows;

  const send = async (id: string): Promise<boolean> => {
    const jobId = await boss.send(REPORT_PDF_QUEUE, { exportId: id }, { deleteAfterSeconds: JOB_RETENTION_SECONDS });
    if (!jobId) return false;
    await sql`select app.report_export_set_job_worker(${id}::uuid, ${jobId}::uuid)`.execute(db);
    return true;
  };

  for (const x of rows) {
    try {
      if (x.action === 'fail') {
        const ok = (await sql<{ ok: boolean }>`select app.report_export_finish(${x.id}::uuid, ${x.attempt_count}, 'failed', null, null, 'pdf_failed', null) as ok`.execute(db)).rows[0]!.ok;
        if (ok) r.failed++;
      } else if (x.action === 'requeue') {
        const released = (await sql<{ ok: boolean }>`select app.report_export_release(${x.id}::uuid, ${x.attempt_count}) as ok`.execute(db)).rows[0]!.ok;
        if (released && (await send(x.id))) r.requeued++;
      } else if (x.action === 'resend') {
        if (await send(x.id)) r.resent++;
      } else {
        const job = x.job_id ? await boss.getJobById(REPORT_PDF_QUEUE, x.job_id) : null;
        if ((!job || FINAL_STATES.has(job.state)) && (await send(x.id))) r.resent++;
      }
    } catch {
      // One stuck row must not stop the others; it is judged again at the next run. Only the count is logged (no ids, no messages).
      r.errors++;
    }
  }

  const pruned = (await sql<{ snapshots_pruned: number; exports_purged: number }>`select snapshots_pruned, exports_purged from app.report_prune()`.execute(db)).rows[0]!;
  r.pruned = pruned.snapshots_pruned;
  r.purged = pruned.exports_purged;
  deps.log({ event: 'reporting.sweep', ...r });
  return r;
}
