import { sql, type Kysely } from 'kysely';

export interface ImportCommitDeps {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  db: Kysely<any>;
  /** Households per transaction. */
  chunk?: number;
  /** Where a failed statistics refresh is reported (default: one JSON line on stderr). */
  log?: (line: string) => void;
}

/**
 * Commits one validated, commit-requested import batch, a chunk of households per transaction (one call of app.import_commit_chunk each).
 * Safe to run again and again: the function only picks up rows still `ok` / `duplicate` and moves each household's rows out of those
 * states in the same transaction, so a retried job continues where the last one stopped and nothing is imported twice.
 * The worker has no KMS and no table reads: the ID numbers arrive already sealed on the rows, and everything is written by the definer function.
 * When this run committed households, the families tables are then analyzed (app.analyze_families, after the chunks committed) so
 * the planner does not keep stale statistics for them. That refresh is best effort: its failure (for example lock_timeout while
 * another analyze runs) is logged and never fails the job, whose data is already committed; autoanalyze catches up later.
 * Returns the number of households handled by this run.
 */
export async function commitImport(deps: ImportCommitDeps, batchId: string): Promise<number> {
  let total = 0;
  for (;;) {
    const r = await sql<{ n: number }>`select app.import_commit_chunk(${batchId}::uuid, ${deps.chunk ?? 50}::int) as n`.execute(deps.db);
    const n = Number(r.rows[0]!.n);
    if (n === 0) break;
    total += n;
  }
  if (total > 0) {
    try {
      await sql`select app.analyze_families()`.execute(deps.db);
    } catch (e) {
      (deps.log ?? ((l: string) => console.error(l)))(JSON.stringify({ alert: 'import_analyze_failed', batchId, detail: (e as Error).message }));
    }
  }
  return total;
}

/** Called when the job has used its last retry: the batch shows as failed and can be committed again. */
export async function markImportFailed(deps: ImportCommitDeps, batchId: string): Promise<void> {
  await sql`select app.import_mark_failed(${batchId}::uuid)`.execute(deps.db);
}
