// Size budget of each public page (the digital ID, id.html, and the application form, apply.html): everything the page loads (its script, the chunks
// that script imports statically, its CSS), brotli-compressed, under 120 KB. It also fails if a page's script graph reaches the staff entry.
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { brotliCompressSync } from 'node:zlib';

const dist = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'dist');
const LIMIT = 120 * 1024;
const staff = readdirSync(join(dist, 'assets')).filter((f) => /^index-.*\.js$/.test(f));
let failed = false;

for (const page of ['id.html', 'apply.html']) {
  const html = readFileSync(join(dist, page), 'utf8');
  const files = new Set();
  const add = (ref) => files.add(ref.replace(/^\//, ''));
  for (const m of html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)) add(m[1]);
  const queue = [...files].filter((f) => f.endsWith('.js'));
  while (queue.length) {
    const f = queue.pop();
    const js = readFileSync(join(dist, f), 'utf8');
    // static imports only: `from"./x.js"` and bare `import"./x.js"`; dynamic import() is not loaded up front
    for (const m of js.matchAll(/(?:from|import)\s*"\.\/([^"]+\.js)"/g)) {
      const ref = `assets/${m[1]}`;
      if (!files.has(ref)) { files.add(ref); queue.push(ref); }
    }
  }
  const reached = [...files].filter((f) => staff.some((s) => f.endsWith(s)));
  if (reached.length) { console.error(`${page} loads the staff entry: ${reached.join(', ')}`); failed = true; continue; }
  let total = 0;
  console.log(page);
  for (const f of [...files].sort()) {
    const n = brotliCompressSync(readFileSync(join(dist, f))).length;
    total += n;
    console.log(`  ${f}  ${(n / 1024).toFixed(1)} KB`);
  }
  console.log(`${page} (brotli): ${(total / 1024).toFixed(1)} KB of ${LIMIT / 1024} KB`);
  if (total > LIMIT) { console.error(`${page} is over budget`); failed = true; }
}
if (failed) process.exit(1);
