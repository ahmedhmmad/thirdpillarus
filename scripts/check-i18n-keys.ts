import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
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

const FIELD_ROOTS = ['app', 'common', 'errors', 'field', 'intake']; // as FIELD_NAMESPACES in export-arb.ts
/** Keys of those namespaces that the field app does not get: web-only texts with an ICU plural, which the exporter does not describe. */
export const FIELD_LEFT_OUT: readonly string[] = ['intake.submitted'];
/** Field-app keys whose ar and en texts use different {placeholders} (the field app needs one signature per key). */
export function placeholderMismatches(ar: Tree, en: Tree): string[] {
  const names = (t: Tree, path: string): string => {
    const v = path.split('.').reduce<string | Tree | undefined>((n, k) => (typeof n === 'object' ? n[k] : undefined), t);
    return typeof v === 'string' ? [...new Set([...v.matchAll(/\{([A-Za-z_][A-Za-z0-9_]*)\}/g)].map((m) => m[1]!))].sort().join(',') : '';
  };
  return flattenKeys(en).filter((k) => FIELD_ROOTS.includes(k.split('.')[0]!) && !FIELD_LEFT_OUT.includes(k) && names(ar, k) !== names(en, k)).sort();
}

/** Literal keys used as t('a.b') or k="a.b" in source text. Dynamic keys (template strings) are not checked. */
export function usedKeys(source: string): string[] {
  const out = new Set<string>();
  for (const m of source.matchAll(/\bt\(\s*['"]([A-Za-z0-9_]+(?:\.[A-Za-z0-9_]+)+)['"]/g)) out.add(m[1]!);
  for (const m of source.matchAll(/\bk=["']([A-Za-z0-9_]+(?:\.[A-Za-z0-9_]+)+)["']/g)) out.add(m[1]!);
  for (const m of source.matchAll(/\?\s*['"]((?:[a-z]+)\.[A-Za-z0-9_.]+)['"]\s*:\s*['"]((?:[a-z]+)\.[A-Za-z0-9_.]+)['"]/g)) { out.add(m[1]!); out.add(m[2]!); }
  return [...out];
}

export function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) return sourceFiles(p);
    return /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f) ? [p] : [];
  });
}

/** Keys used in code but missing from the given catalog. */
export function missingUsed(catalog: Tree, files: string[]): string[] {
  const have = new Set(flattenKeys(catalog));
  const used = new Set(files.flatMap((f) => usedKeys(readFileSync(f, 'utf8'))));
  return [...used].filter((k) => !have.has(k)).sort();
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const dir = new URL('../packages/shared/src/i18n/', import.meta.url);
  const load = (f: string): Tree => JSON.parse(readFileSync(new URL(f, dir), 'utf8'));
  const r = checkKeys(load('ar.json'), load('en.json'));
  for (const k of r.missingInAr) console.error(`missing in ar: ${k}`);
  for (const k of r.missingInEn) console.error(`missing in en: ${k}`);
  const mismatched = placeholderMismatches(load('ar.json'), load('en.json'));
  for (const k of mismatched) console.error(`placeholders differ between ar and en: ${k}`);
  const files = sourceFiles(fileURLToPath(new URL('../apps/web/src/', import.meta.url)));
  let bad = !r.ok || mismatched.length > 0;
  for (const [name, cat] of [['ar', load('ar.json')], ['en', load('en.json')]] as const) {
    for (const k of missingUsed(cat, files)) { console.error(`used in apps/web/src but missing in ${name}: ${k}`); bad = true; }
  }
  if (bad) process.exit(1);
  console.log('i18n keys in sync');
}
