// @vitest-environment node
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const sources = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? sources(join(dir, e.name)) : /\.(ts|tsx)$/.test(e.name) && !/\.test\.tsx?$/.test(e.name) ? [join(dir, e.name)] : []));

/** The parts of the shared contract the application form is made of, each by its path: the shared index would bring the whole package. */
const SHARED = ['schemas/public-application', 'schemas/families', 'schemas/documents', 'forms/catalog', 'forms/intake-questions', 'forms/intake-answers'].map((p) => `@bms/shared/src/${p}`);

describe('the public pages stay apart from the staff app', () => {
  it('import only React, the QR library, the application form\'s shared rules and their own files (this folder and apply/)', () => {
    const bad: string[] = [];
    for (const f of sources(__dirname)) {
      for (const m of readFileSync(f, 'utf8').matchAll(/(?:from|import)\s+'([^']+)'/g)) {
        const spec = m[1]!;
        const ok = SHARED.includes(spec) || spec.startsWith('./') || spec === 'react' || spec === 'react-dom/client' || spec === 'qrcode' || spec === '../../styles/fonts.css' || spec === '../../styles/tokens.css'
          || (spec.startsWith('../') && !spec.startsWith('../../') && f.includes(`${join(__dirname, 'apply')}`)); // apply/ reaches only the files of this folder
        if (!ok) bad.push(`${f.slice(__dirname.length + 1)}: ${spec}`);
      }
    }
    expect(bad).toEqual([]);
  });

  it('each page reaches the shared styles through its own stylesheet, so no CSS of one page lands in the other or in the staff bundle', () => {
    const css = (p: string) => readFileSync(join(__dirname, p), 'utf8');
    for (const p of ['public.css', 'apply/apply.css']) expect(css(p)).toMatch(/@import '(\.\.\/)+styles\/fonts\.css';/);
    const jsImportsCss = sources(__dirname).flatMap((f) => [...readFileSync(f, 'utf8').matchAll(/import\s+'([^']+\.css)'/g)].map((m) => `${f.slice(__dirname.length + 1)}: ${m[1]}`));
    expect(jsImportsCss.sort()).toEqual(['apply-entry.tsx: ./apply/apply.css', 'public-entry.tsx: ./public.css']);
  });

  it('the application page has no third-party script outside Turnstile and no storage or cookie access', () => {
    const files = sources(join(__dirname, 'apply')).map((f) => [f, readFileSync(f, 'utf8')] as const);
    for (const [f, text] of files) {
      expect(text, f).not.toMatch(/localStorage|sessionStorage|indexedDB|document\.cookie/);
      for (const m of text.matchAll(/https?:\/\/[^'"`\s)]+/g)) expect(m[0], f).toMatch(/^https:\/\/challenges\.cloudflare\.com\//);
    }
  });
});
