// Runs INSIDE the built worker image (as the `node` user, Chromium sandbox on):
//   podman run --rm --init --shm-size 256m --memory 768m <image> node_modules/.bin/tsx scripts/pdf-image-check.ts
// (--init matches compose's init: true; without an init process Chromium's exited helpers stay as zombies under PID 1.)
// Renders the real Arabic metrics report with 30 programs (the Task 9 fixture), checks %PDF-,
// that no chromium process is left, and prints the container's peak memory. Prints sizes and timings only, never content.
import { readFileSync, readdirSync } from 'node:fs';
import { metricsHtml } from '../src/pdf/metrics-template';
import { dashboardData } from '../src/pdf/pdf-fixtures';
import { renderPdf } from '../src/pdf/render-pdf';

function chromiumProcesses(): number {
  let n = 0;
  for (const pid of readdirSync('/proc').filter((d) => /^\d+$/.test(d))) {
    try {
      if (/chrom/i.test(readFileSync(`/proc/${pid}/comm`, 'utf8'))) n++;
    } catch { /* process ended */ }
  }
  return n;
}

async function main(): Promise<void> {
  if (process.getuid?.() === 0) throw new Error('must run as the non-root node user');
  const started = Date.now();
  // the real Arabic metrics template with the review-focus fixture: 30 programs, a 60-character name, per-country ranges
  const pdf = await renderPdf(metricsHtml(dashboardData({ lang: 'ar', programs: 30, sameRange: false, reversals: true })));
  if (pdf.subarray(0, 5).toString() !== '%PDF-') throw new Error('output is not a PDF');
  // Chromium's helpers may take a moment to leave /proc after browser.close(): allow 5 s, then it is a leak.
  let left = chromiumProcesses();
  for (let i = 0; i < 50 && left > 0; i++) { await new Promise((r) => setTimeout(r, 100)); left = chromiumProcesses(); }
  if (left !== 0) throw new Error(`${left} chromium process(es) left behind`);
  const peak = Number(readFileSync('/sys/fs/cgroup/memory.peak', 'utf8').trim());
  console.log(JSON.stringify({ event: 'pdf_image_check', ok: true, uid: process.getuid?.(), pdfBytes: pdf.length, ms: Date.now() - started, chromiumLeft: left, memoryPeakMiB: Math.round(peak / 1048576) }));
}

main().catch((e) => { console.error(JSON.stringify({ event: 'pdf_image_check', ok: false, error: String((e as Error).message).slice(0, 300) })); process.exit(1); });
