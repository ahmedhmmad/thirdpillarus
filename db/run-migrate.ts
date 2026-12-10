// Pipeline entrypoint: applies pending migrations. DATABASE_URL must connect as bms_migrator (member of app_migrator).
// Migrations MUST be backward-compatible with the previous release (expand -> backfill -> contract across releases).
import { migrate } from './migrate.ts';

const url = process.env.DATABASE_URL;
if (!url) {
  console.error('DATABASE_URL is required');
  process.exit(1);
}
await migrate(url);
console.log('migrations up to date');
