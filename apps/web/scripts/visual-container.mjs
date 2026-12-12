// Writes the Linux visual baselines (apps/web/e2e/__screenshots__) inside the Playwright container, with Podman.
// The repo is mounted read-only at /src and copied to /work without node_modules, so host installs never leak in;
// only the screenshots directory is mounted writable (at /out).
// Usage: pnpm --filter @bms/web e2e:visual:update [-- extra playwright args, e.g. e2e/visual/gallery.spec.ts]
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const PLAYWRIGHT_VERSION = '1.65.2';
const IMAGE = `mcr.microsoft.com/playwright:v${PLAYWRIGHT_VERSION}-noble`;
const PNPM = '9.15.9';

const web = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const repo = resolve(web, '..', '..');
const shots = join(web, 'e2e', '__screenshots__');

function fail(message) {
  console.error(`visual-container: ${message}`);
  process.exit(1);
}

// The image's browsers must be the ones the installed @playwright/test drives.
const installed = JSON.parse(readFileSync(createRequire(join(web, 'package.json')).resolve('@playwright/test/package.json'), 'utf8')).version;
if (installed !== PLAYWRIGHT_VERSION) {
  fail(`@playwright/test is ${installed} but the image is ${IMAGE}. Update PLAYWRIGHT_VERSION here (and CI) to ${installed}.`);
}

const podman = (args, opts = {}) => spawnSync('podman', args, { encoding: 'utf8', ...opts });

const probe = podman(['version', '--format', '{{.Server.Version}}']);
if (probe.error) fail(`podman was not found (${probe.error.message}). Install Podman, then run "podman machine start".`);
if (probe.status !== 0) {
  fail(`Podman is not reachable; is the Podman machine running? Start it with "podman machine start" (default machine: podman-machine-default).\n${probe.stderr.trim()}`);
}

mkdirSync(shots, { recursive: true });
// A leading "--" (as in `node visual-container.mjs -- e2e/visual/x.spec.ts`) would reach Playwright, which then reads
// every later flag as a file filter; drop it. Pass --update-snapshots=all to rewrite images that still match within
// the 1 % tolerance (e.g. after a small deliberate change).
const args = process.argv.slice(2);
if (args[0] === '--') args.shift();
const extra = args.map((a) => `'${a.replace(/'/g, `'\\''`)}'`).join(' ');

const inside = [
  'set -eu',
  'mkdir -p /work',
  // Copy the repo without installs, build output or VCS data. Existing baselines travel along, so a run filtered
  // to one spec returns every other spec's images unchanged.
  "cd /src && tar --exclude='./.git' --exclude='node_modules' --exclude='dist' --exclude='test-results' --exclude='cdk.out' -cf - . | tar -xf - -C /work",
  `npm install -g pnpm@${PNPM} >/dev/null 2>&1`,
  'cd /work',
  'CI=1 pnpm install --frozen-lockfile',
  `pnpm --filter @bms/web e2e --grep @visual --update-snapshots=changed ${extra}`,
  // Copy back: new and changed baselines overwrite; nothing is deleted (remove a retired spec's images by hand).
  'cp -R apps/web/e2e/__screenshots__/. /out/',
  'echo "visual-container: baselines written"',
].join('\n');

console.log(`visual-container: running ${IMAGE}`);
const run = podman(
  ['run', '--rm', '--ipc=host', '-v', `${repo}:/src:ro`, '-v', `${shots}:/out`, '-w', '/src', IMAGE, 'bash', '-c', inside],
  { stdio: 'inherit' },
);
process.exit(run.status ?? 1);
