import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

type Tree = { [k: string]: string | Tree };

export function flattenKeys(t: Tree, prefix = ''): string[] {
  return Object.entries(t).flatMap(([k, v]) =>
    typeof v === 'string' ? [prefix + k] : flattenKeys(v, `${prefix}${k}.`),
  );
}

export function checkKeys(ar: Tree, en: Tree) {
  const a = new Set(flattenKeys(ar));
  const e = new Set(flattenKeys(en));
  const missingInAr = [...e].filter((k) => !a.has(k)).sort();
  const missingInEn = [...a].filter((k) => !e.has(k)).sort();
  return { ok: missingInAr.length + missingInEn.length === 0, missingInAr, missingInEn };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const dir = new URL('../packages/shared/src/i18n/', import.meta.url);
  const load = (f: string): Tree => JSON.parse(readFileSync(new URL(f, dir), 'utf8'));
  const r = checkKeys(load('ar.json'), load('en.json'));
  for (const k of r.missingInAr) console.error(`missing in ar: ${k}`);
  for (const k of r.missingInEn) console.error(`missing in en: ${k}`);
  if (!r.ok) process.exit(1);
  console.log('i18n keys in sync');
}
