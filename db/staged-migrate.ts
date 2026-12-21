import { cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bootstrapMasterRoles } from '@bms/test-db';
import { migrate } from './migrate';

const here = dirname(fileURLToPath(import.meta.url));
const migrations = join(here, 'migrations');

/**
 * Apply only the migrations up to and including the one starting with `prefix` (e.g. '0053'), so a test can plant data first.
 * Also runs the master's one-time role setup, as staging and prod have it before a later full migrate.
 */
export async function migrateThrough(url: string, prefix: string): Promise<void> {
  await bootstrapMasterRoles(url);
  const dir = mkdtempSync(join(tmpdir(), 'bms-staged-'));
  try {
    mkdirSync(dir, { recursive: true });
    for (const f of readdirSync(migrations).filter((n) => n.endsWith('.sql') && n.slice(0, 4) <= prefix)) cpSync(join(migrations, f), join(dir, f));
    await migrate(url, dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
