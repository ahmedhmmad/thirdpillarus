// Runs INSIDE the built worker image (as the `node` user, Chromium sandbox on):
//   podman run --rm --init --shm-size 256m --memory 768m <image> node_modules/.bin/tsx scripts/pdf-image-check.ts
// (--init matches compose's init: true; without an init process Chromium's exited helpers stay as zombies under PID 1.)
// Renders a 30-program Arabic table (a placeholder; Task 9 swaps in the real fixture and re-runs this), checks %PDF-,
// that no chromium process is left, and prints the container's peak memory. Prints sizes and timings only, never content.
import { readFileSync, readdirSync } from 'node:fs';
import { fontFaceCss } from '../src/pdf/fonts';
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

function placeholderHtml(): string {
  const rows = Array.from({ length: 30 }, (_, i) =>
    `<tr><td>برنامج المساعدة رقم ${i + 1}</td><td>${(i + 1) * 12}</td><td>${(i + 1) * 340}.00 USD</td></tr>`).join('');
  return `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><style>${fontFaceCss()}
body{font-family:'IBM Plex Sans Arabic','Source Sans 3',sans-serif}h1{font-family:'League Spartan','IBM Plex Sans Arabic'}
table{width:100%;border-collapse:collapse}td,th{border:1px solid #ccc;padding:4px}</style></head>
<body><h1>تقرير المؤشرات</h1><table><thead><tr><th>البرنامج</th><th>العدد</th><th>المبلغ</th></tr></thead><tbody>${rows}</tbody></table></body></html>`;
}

async function main(): Promise<void> {
  if (process.getuid?.() === 0) throw new Error('must run as the non-root node user');
  const started = Date.now();
  const pdf = await renderPdf(placeholderHtml());
  if (pdf.subarray(0, 5).toString() !== '%PDF-') throw new Error('output is not a PDF');
  // Chromium's helpers may take a moment to leave /proc after browser.close(): allow 5 s, then it is a leak.
  let left = chromiumProcesses();
  for (let i = 0; i < 50 && left > 0; i++) { await new Promise((r) => setTimeout(r, 100)); left = chromiumProcesses(); }
  if (left !== 0) throw new Error(`${left} chromium process(es) left behind`);
  const peak = Number(readFileSync('/sys/fs/cgroup/memory.peak', 'utf8').trim());
  console.log(JSON.stringify({ event: 'pdf_image_check', ok: true, uid: process.getuid?.(), pdfBytes: pdf.length, ms: Date.now() - started, chromiumLeft: left, memoryPeakMiB: Math.round(peak / 1048576) }));
}

main().catch((e) => { console.error(JSON.stringify({ event: 'pdf_image_check', ok: false, error: String((e as Error).message).slice(0, 300) })); process.exit(1); });
