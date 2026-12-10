// @vitest-environment node
import { readFileSync } from 'node:fs';
import opentype from 'opentype.js';
import { decompress } from 'wawoff2';
import { describe, expect, it } from 'vitest';

describe.each([400, 600, 700])('IBM Plex Sans Arabic %i', (w) => {
  it('keeps GSUB init/medi/fina/liga', async () => {
    const woff2 = readFileSync(new URL(`../../public/fonts/ibm-plex-sans-arabic-arabic-${w}-normal.woff2`, import.meta.url));
    const ttf = await decompress(woff2);
    const font = opentype.parse(new Uint8Array(ttf).buffer);
    const tags = new Set(
      (font.tables.gsub as { features: { tag: string }[] }).features.map((f) => f.tag),
    );
    for (const t of ['init', 'medi', 'fina']) expect(tags.has(t), t).toBe(true);
    // IBM Plex Sans Arabic encodes ligatures (lam-alef) under rlig, not liga.
    expect(tags.has('liga') || tags.has('rlig')).toBe(true);
  });
});
