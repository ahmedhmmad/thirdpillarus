import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { flattenKeys } from './check-i18n-keys';

type Tree = { [k: string]: string | Tree };
const src = new URL('../packages/shared/src/i18n/', import.meta.url);
const out = new URL('../dist/arb/', import.meta.url);

function flat(t: Tree, prefix = ''): Record<string, string> {
  const o: Record<string, string> = {};
  for (const k of flattenKeys(t)) {
    const v = k.split('.').reduce<string | Tree>((n, p) => (n as Tree)[p]!, t);
    // ARB keys must be valid Dart identifiers: dots become underscores.
    o[prefix + k.replace(/\./g, '_')] = v as string;
  }
  return o;
}

mkdirSync(out, { recursive: true });
for (const lang of ['ar', 'en']) {
  const tree: Tree = JSON.parse(readFileSync(new URL(`${lang}.json`, src), 'utf8'));
  writeFileSync(
    new URL(`app_${lang}.arb`, out),
    JSON.stringify({ '@@locale': lang, ...flat(tree) }, null, 2) + '\n',
  );
}
console.log('wrote dist/arb/app_{ar,en}.arb');
