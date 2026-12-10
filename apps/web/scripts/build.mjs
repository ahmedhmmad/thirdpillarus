// Release builds must never contain the e2e sign-in stand-in: refuse to build if VITE_E2E is set.
// `--e2e` builds for Playwright with VITE_E2E=1 into dist (used only by `build:e2e`).
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const e2e = process.argv.includes('--e2e');
if (!e2e && process.env.VITE_E2E) {
  console.error('VITE_E2E is set: refusing to make a release build (it would ship the test sign-in bypass). Unset it, or use build:e2e.');
  process.exit(1);
}
const vite = join(dirname(createRequire(import.meta.url).resolve('vite/package.json')), 'bin', 'vite.js');
const r = spawnSync(process.execPath, [vite, 'build'], { stdio: 'inherit', env: { ...process.env, ...(e2e ? { VITE_E2E: '1' } : {}) } });
process.exit(r.status ?? 1);
