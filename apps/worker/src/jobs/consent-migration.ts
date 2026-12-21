import { sql, type Kysely } from 'kysely';

export interface ConsentMigrationDeps {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  db: Kysely<any>;
  log?: (line: Record<string, unknown>) => void;
}

/**
 * Runs one authorized legacy consent migration batch (design 7) through app.consent_migration_apply, one transaction: it writes the
 * `legacy_consent` events and opens the exceptions of the plan the System Admin reviewed. The plan is computed by the same database
 * function as the dry run, and the function refuses (`dry_run_stale`) when the data changed since that dry run.
 * Idempotent per (person, contact, batch cutoff): a tuple already granted, or ever withdrawn, is not in the plan, and an exception already
 * open (or resolved) is not opened again, so a retried or repeated job adds nothing. Logs counts only.
 */
export async function runConsentMigration(deps: ConsentMigrationDeps, batchId: string): Promise<{ events: number; exceptions: number }> {
  const r = await sql<{ out: { events: number; exceptions: number } }>`select app.consent_migration_apply(${batchId}::uuid) as out`.execute(deps.db);
  const out = r.rows[0]!.out;
  (deps.log ?? ((l: Record<string, unknown>) => console.log(JSON.stringify(l))))({ event: 'consent.migration', batchId, events: out.events ?? 0, exceptions: out.exceptions ?? 0 });
  return { events: Number(out.events ?? 0), exceptions: Number(out.exceptions ?? 0) };
}
