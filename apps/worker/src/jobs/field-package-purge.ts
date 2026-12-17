import { sql, type Kysely } from 'kysely';

export interface PurgeResult { chunks: number; packages: number }

/**
 * Deletes the offline-package snapshots of the field app that nobody may use any more (app.field_package_purge): chunks older than
 * 24 hours (they hold names and faces) and manifests older than 30 days. One log line, counts only.
 */
export async function runFieldPackagePurge(
  db: Kysely<any>, // eslint-disable-line @typescript-eslint/no-explicit-any
  log: (line: Record<string, unknown>) => void,
): Promise<PurgeResult> {
  const r = (await sql<{ chunks_deleted: number; packages_deleted: number }>`select chunks_deleted, packages_deleted from app.field_package_purge()`.execute(db)).rows[0]!;
  const out = { chunks: Number(r.chunks_deleted), packages: Number(r.packages_deleted) };
  log({ event: 'field.package_purge', ...out });
  return out;
}
