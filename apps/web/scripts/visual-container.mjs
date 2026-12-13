// Writes the Linux visual baselines (apps/web/e2e/__screenshots__) inside the Playwright container, with Podman.
// The repo is mounted read-only at /src and copied to /work without node_modules, so host installs never leak in;
// only the screenshots directory is mounted writable (at /out).
//
// Usage: pnpm --filter @bms/web e2e:visual:update [-- [--check] [--strict] extra playwright args, e.g. e2e/visual/gallery.spec.ts]
//   (default)  Update: every baseline with any differing pixel is rewritten (VISUAL_STRICT=1: no pixel budget; only
//              the per-pixel colour threshold that ignores anti-aliasing shade), so a stale baseline that would still
//              pass within the normal budget does not survive. Unchanged baselines are not touched. It prints how many
//              baselines it wrote; on unchanged code that is 0.
//   --check    Compare only, at the normal budget (as CI does); writes nothing.
//   --strict   With --check: compare with no pixel budget and print the differing pixel counts (the noise
//              measurement behind the budget in playwright.config.ts).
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
// every later flag as a file filter; drop it. Our own flags are taken out; the rest go to Playwright.
const args = process.argv.slice(2);
if (args[0] === '--') args.shift();
const own = new Set(['--check', '--strict']);
const check = args.includes('--check');
const strict = args.includes('--strict');
if (strict && !check) fail('--strict only goes with --check (an update is always strict).');
const extra = args.filter((a) => !own.has(a)).map((a) => `'${a.replace(/'/g, `'\\''`)}'`).join(' ');

const SHOTS = 'apps/web/e2e/__screenshots__';
const update = [
  // No differing pixel allowed while updating (playwright.config.ts): Playwright rewrites every baseline that differs.
  `VISUAL_STRICT=1 pnpm --filter @bms/web e2e --grep @visual --update-snapshots=changed ${extra} || status=$?`,
  // Copy back only what is new or changed against the working tree's baselines, and count it. Nothing is deleted
  // (remove a retired spec's images by hand); unchanged files are not touched.
  `written=0; for f in $(cd ${SHOTS} && find . -type f -name '*.png' | sort); do`,
  `  if ! cmp -s "${SHOTS}/$f" "/src/${SHOTS}/$f" 2>/dev/null; then`,
  '    mkdir -p "/out/$(dirname "$f")"',
  `    cp "${SHOTS}/$f" "/out/$f"`,
  '    echo "visual-container: wrote $f"; written=$((written + 1))',
  '  fi',
  'done',
  'echo "visual-container: baselines written: $written"',
];
const compare = [
  `${strict ? 'VISUAL_STRICT=1 ' : ''}pnpm --filter @bms/web e2e --grep @visual --update-snapshots=none ${extra} 2>&1 | tee /tmp/visual.log || status=$?`,
  // Playwright reports "N pixels (ratio ...) are different" per failing screenshot.
  "echo \"visual-container: differing screenshots: $(grep -c 'pixels (ratio' /tmp/visual.log || true)\"",
  "grep -o '[0-9]* pixels (ratio [0-9.]* of all image pixels) are different' /tmp/visual.log | sort -n | tail -n 5 | sed 's/^/visual-container: max diffs: /' || true",
];

const inside = [
  'set -euo pipefail',
  'status=0',
  'mkdir -p /work',
  // Copy the repo without installs, build output or VCS data. Existing baselines travel along, so a run filtered
  // to one spec returns every other spec's images unchanged.
  "cd /src && tar --exclude='./.git' --exclude='node_modules' --exclude='dist' --exclude='test-results' --exclude='cdk.out' -cf - . | tar -xf - -C /work",
  `npm install -g pnpm@${PNPM} >/dev/null 2>&1`,
  'cd /work',
  'CI=1 pnpm install --frozen-lockfile',
  ...(check ? compare : update),
  'exit $status',
].join('\n');

console.log(`visual-container: ${check ? `checking${strict ? ' at zero tolerance' : ''}` : 'updating'} in ${IMAGE}`);
const run = podman(
  ['run', '--rm', '--ipc=host', '-v', `${repo}:/src:ro`, '-v', `${shots}:/out`, '-w', '/src', IMAGE, 'bash', '-c', inside],
  { stdio: 'inherit' },
);
process.exit(run.status ?? 1);
