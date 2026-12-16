import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { flattenKeys } from './check-i18n-keys';

type Tree = { [k: string]: string | Tree };
const src = new URL('../packages/shared/src/i18n/', import.meta.url);
const out = new URL('../dist/arb/', import.meta.url);
const fieldOut = new URL('../apps/field/lib/l10n/', import.meta.url);

/** Top-level namespaces the field app uses. The web catalogue has i18next-only syntax elsewhere ({{n}}, plurals) that gen-l10n cannot parse. */
export const FIELD_NAMESPACES = ['app', 'common', 'errors', 'field'];

export function flat(t: Tree, prefix = ''): Record<string, string> {
  const o: Record<string, string> = {};
  for (const k of flattenKeys(t)) {
    const v = k.split('.').reduce<string | Tree>((n, p) => (n as Tree)[p]!, t);
    // ARB keys must be valid Dart identifiers: dots become underscores.
    o[prefix + k.replace(/\./g, '_')] = v as string;
  }
  return o;
}

/** Field-app ARB: the field namespaces only, keys sorted, with the `@key` placeholder metadata gen-l10n requires. */
export function fieldArb(lang: string, tree: Tree): Record<string, unknown> {
  const picked: Tree = {};
  for (const ns of FIELD_NAMESPACES) if (tree[ns] !== undefined) picked[ns] = tree[ns]!;
  const entries = Object.entries(flat(picked)).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const arb: Record<string, unknown> = { '@@locale': lang };
  for (const [key, text] of entries) {
    arb[key] = text;
    const names = [...new Set([...text.matchAll(/\{([A-Za-z_][A-Za-z0-9_]*)\}/g)].map((m) => m[1]!))];
    if (names.length > 0) {
      arb[`@${key}`] = { placeholders: Object.fromEntries(names.map((n) => [n, {}])) };
    }
  }
  return arb;
}

mkdirSync(out, { recursive: true });
mkdirSync(fieldOut, { recursive: true });
for (const lang of ['ar', 'en']) {
  const tree: Tree = JSON.parse(readFileSync(new URL(`${lang}.json`, src), 'utf8'));
  writeFileSync(
    new URL(`app_${lang}.arb`, out),
    JSON.stringify({ '@@locale': lang, ...flat(tree) }, null, 2) + '\n',
  );
  writeFileSync(new URL(`app_${lang}.arb`, fieldOut), JSON.stringify(fieldArb(lang, tree), null, 2) + '\n');
}
console.log('wrote dist/arb/app_{ar,en}.arb and apps/field/lib/l10n/app_{ar,en}.arb');
