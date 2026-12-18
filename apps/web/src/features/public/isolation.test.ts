// @vitest-environment node
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

describe('the public page stays apart from the staff app', () => {
  it('imports only React, the QR library and its own files', () => {
    const dir = __dirname;
    const bad: string[] = [];
    for (const f of readdirSync(dir).filter((n) => /\.(ts|tsx)$/.test(n) && !/\.test\.tsx?$/.test(n))) {
      for (const m of readFileSync(join(dir, f), 'utf8').matchAll(/(?:from|import)\s+'([^']+)'/g)) {
        const spec = m[1]!;
        const ok = spec.startsWith('./') || spec === 'react' || spec === 'react-dom/client' || spec === 'qrcode' || spec === '../../styles/fonts.css' || spec === '../../styles/tokens.css';
        if (!ok) bad.push(`${f}: ${spec}`);
      }
    }
    expect(bad).toEqual([]);
  });
});
