// Writes docs/plans/2026-12-15-phase-3c-arabic-review.md: every i18n key Phase 3c added, with its English and Arabic text,
// for the native-speaker review. Run from the repo root:
//   npx tsx scripts/arabic-review-3c.ts [base-ref]        (default base: the commit the branch left main from)
// New = present in packages/shared/src/i18n/{en,ar}.json now and absent from the same file at the base ref.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';

type Tree = { [k: string]: string | Tree };
const FILES = { en: 'packages/shared/src/i18n/en.json', ar: 'packages/shared/src/i18n/ar.json' } as const;

const git = (...args: string[]): string => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).trim();
const flatten = (t: Tree, prefix = ''): Map<string, string> => {
  const out = new Map<string, string>();
  for (const [k, v] of Object.entries(t)) {
    if (typeof v === 'string') out.set(prefix + k, v);
    else for (const [fk, fv] of flatten(v, `${prefix}${k}.`)) out.set(fk, fv);
  }
  return out;
};
const read = (ref: string | null, file: string): Map<string, string> =>
  flatten(JSON.parse(ref ? git('show', `${ref}:${file}`) : readFileSync(file, 'utf8')) as Tree);

const base = process.argv[2] ?? git('merge-base', 'HEAD', 'main');
const en = read(null, FILES.en), ar = read(null, FILES.ar);
const enBase = read(base, FILES.en), arBase = read(base, FILES.ar);
const fresh = [...en.keys()].filter((k) => !enBase.has(k) || !arBase.has(k));
const missingAr = fresh.filter((k) => !ar.has(k));

const cell = (s: string | undefined): string => (s ?? '*missing*').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
const groups = new Map<string, string[]>();
for (const k of fresh) {
  const ns = k.split('.')[0]!;
  groups.set(ns, [...(groups.get(ns) ?? []), k]);
}

const lines: string[] = [
  '# Phase 3c: Arabic review list',
  '',
  `Every translation key Phase 3c added (present now in \`en.json\` or \`ar.json\`, absent at \`${base.slice(0, 7)}\`, where the branch left main), with its English and Arabic text, for a native speaker to read before the field app reaches staff.`,
  '',
  '**How this file was made:** `npx tsx scripts/arabic-review-3c.ts` compares `packages/shared/src/i18n/en.json` and `ar.json` against the base commit and writes this file. Nothing here is typed by hand, so regenerate it (not edit it) if keys change. The field app reads the `app`, `common`, `errors` and `field` namespaces through `scripts/export-arb.ts`; the other namespaces are the web screens of Task 8 (Devices tab, close with missing files, receipts on the duplicate review).',
  '',
  `**${fresh.length} keys** in ${groups.size} namespaces${missingAr.length ? `; **${missingAr.length} have no Arabic**` : '; every key has both languages'}. Placeholders in braces (for example \`{name}\`) are filled in by the app and must stay exactly as written.`,
  '',
  '**Status: pending review by a native Arabic speaker.** Wording rule for beneficiaries: names, "the family", "the person", "they"; no labels. Every refusal must say why and who or what is needed.',
  '',
];
for (const [ns, keys] of groups) {
  lines.push(`## ${ns} (${keys.length})`, '', '| Key | English | Arabic |', '|---|---|---|');
  for (const k of keys) lines.push(`| \`${k}\` | ${cell(en.get(k))} | ${cell(ar.get(k))} |`);
  lines.push('');
}
writeFileSync('docs/plans/2026-12-15-phase-3c-arabic-review.md', `${lines.join('\n')}\n`);
console.log(`${fresh.length} new keys in ${groups.size} namespaces (${missingAr.length} without Arabic) written.`);
