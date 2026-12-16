import { sql, type Kysely } from 'kysely';
import type { Browser } from 'playwright-core';
import { ExportDataSchema } from '@bms/shared';
import { metricsHtml } from '../pdf/metrics-template';
import type { renderPdf } from '../pdf/render-pdf';
import { statementHtml } from '../pdf/statement-template';

export interface PdfFileStore {
  put(key: string, body: Buffer, contentType: string): Promise<void>;
  delete(key: string): Promise<void>;
}

export interface ReportPdfDeps {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  db: Kysely<any>;
  s3: PdfFileStore;
  render: typeof renderPdf;
  now: () => Date;
  log: (line: Record<string, unknown>) => void;
  /** Heartbeat period; 15 s unless a test says otherwise. */
  heartbeatMs?: number;
}

/** The pg-boss job as the handler sees it (the queue is registered with includeMetadata: true). */
export interface ReportPdfJob { data: { exportId: string }; retryCount: number; retryLimit: number }

export const HEARTBEAT_MS = 15_000;

type Outcome = 'done' | 'skipped' | 'refused' | 'stale' | 'released' | 'failed';

interface Claim { attempt: number; kind: 'dashboard' | 'statement'; report_data: unknown }

/**
 * One attempt at one export (call 16). Claim, check lock and permission, render the FROZEN report_data (no source table is
 * read), upload `exports/<id>-<attempt>.pdf`, check again, finish. Only the current attempt can finish; a failed attempt gives
 * the job back (release) and rethrows so pg-boss retries; the last attempt fails the export as `pdf_failed`.
 * country_locked and permission_revoked end the export without throwing, so there is no retry.
 * Logs one line: ids, codes and timings only, never names, rendered HTML, report_data or Chromium output.
 */
export async function runReportPdf(deps: ReportPdfDeps, job: ReportPdfJob): Promise<void> {
  const { db, s3 } = deps;
  const id = job.data.exportId;
  const t0 = deps.now().getTime();
  let attempt = 0;
  let kind: string | undefined;
  let outcome: Outcome = 'skipped';
  let errorCode: string | undefined;
  let sizeBytes: number | undefined;
  let uploaded: string | undefined;
  let timer: NodeJS.Timeout | undefined;
  let lost = false;
  let browser: Browser | undefined;

  const finish = async (status: 'done' | 'failed', key: string | null, size: number | null, error: string | null, params: Record<string, unknown> | null): Promise<boolean> =>
    (await sql<{ ok: boolean }>`select app.report_export_finish(${id}::uuid, ${attempt}, ${status}, ${key}, ${size}, ${error}, ${params === null ? null : JSON.stringify(params)}::jsonb) as ok`.execute(db)).rows[0]!.ok;
  const guard = async () => (await sql<{ ok: boolean; error: string | null; params: Record<string, unknown> | null }>`select ok, error, params from app.report_export_guard(${id}::uuid)`.execute(db)).rows[0]!;
  const dropUploaded = async (): Promise<void> => {
    if (!uploaded) return;
    const key = uploaded;
    uploaded = undefined;
    await s3.delete(key).catch(() => undefined); // best effort: a leftover is never referenced and the lifecycle rule removes it
  };

  try {
    const claim = (await sql<Claim>`select attempt, kind, report_data from app.report_export_claim(${id}::uuid)`.execute(db)).rows[0];
    if (!claim) return; // another attempt is alive, or the export is finished
    attempt = claim.attempt;
    kind = claim.kind;

    const first = await guard();
    if (!first.ok) {
      await finish('failed', null, null, first.error, first.params);
      outcome = 'refused';
      errorCode = first.error ?? undefined;
      return;
    }

    // Heartbeat: if this attempt is no longer the current one, stop work. Closing Chromium makes the render reject.
    timer = setInterval(() => {
      void sql<{ ok: boolean }>`select app.report_export_heartbeat(${id}::uuid, ${attempt}) as ok`.execute(db).then(
        (res) => {
          if (res.rows[0]!.ok) return;
          lost = true;
          void browser?.close().catch(() => undefined);
        },
        () => undefined, // a database blip: the next beat tries again; the claim only expires after 90 s
      );
    }, deps.heartbeatMs ?? HEARTBEAT_MS);

    const parsed = ExportDataSchema.safeParse(claim.report_data);
    if (!parsed.success) {
      // Nothing to render (data purged or from an unknown version): retrying cannot help.
      await finish('failed', null, null, 'pdf_failed', null);
      outcome = 'failed';
      errorCode = 'pdf_failed';
      return;
    }
    const data = parsed.data;
    const html = data.kind === 'dashboard' ? metricsHtml(data) : statementHtml(data);
    const pdf = await deps.render(html, { onBrowser: (b) => { browser = b; if (lost) void b.close().catch(() => undefined); } });
    if (lost) { outcome = 'stale'; return; }

    const key = `exports/${id}-${attempt}.pdf`;
    await s3.put(key, pdf, 'application/pdf');
    uploaded = key;
    sizeBytes = pdf.length;
    if (lost) { outcome = 'stale'; return; } // finally deletes the uploaded object

    const second = await guard();
    if (!second.ok) {
      await dropUploaded();
      await finish('failed', null, null, second.error, second.params);
      outcome = 'refused';
      errorCode = second.error ?? undefined;
      return;
    }
    if (await finish('done', key, pdf.length, null, null)) {
      uploaded = undefined; // referenced by the row now
      outcome = 'done';
    } else {
      await dropUploaded(); // a stale attempt: its file is never referenced
      outcome = 'stale';
    }
  } catch (e) {
    await dropUploaded();
    if (!attempt) throw e; // the claim itself failed: nothing to release
    errorCode = 'pdf_failed';
    if (lost) { outcome = 'stale'; return; }
    if (job.retryCount >= job.retryLimit) {
      await finish('failed', null, null, 'pdf_failed', null).catch(() => undefined);
      outcome = 'failed';
      return;
    }
    outcome = 'released';
    await sql`select app.report_export_release(${id}::uuid, ${attempt})`.execute(db).catch(() => undefined);
    throw e; // pg-boss retries this job
  } finally {
    clearInterval(timer);
    await dropUploaded(); // any outcome but done: the object is never referenced
    deps.log({
      event: 'reporting.pdf', exportId: id, kind, attempt, ms: deps.now().getTime() - t0, sizeBytes, outcome,
      ...(errorCode ? { error: errorCode } : {}),
    });
  }
}
