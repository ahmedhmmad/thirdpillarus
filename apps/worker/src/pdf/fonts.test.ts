import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { FONT_FILES, FONTS_DIR, fontFaceCss } from './fonts';

const sha = (p: string) => createHash('sha256').update(readFileSync(p)).digest('hex');
const WEB = new URL('../../../web/public/fonts/', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');

describe('pdf fonts', () => {
  it('ships exactly the 6 files and each is byte-identical to the web copy', () => {
    expect(readdirSync(FONTS_DIR).sort()).toEqual(FONT_FILES.map((f) => f.file).sort());
    expect(FONT_FILES).toHaveLength(6);
    for (const f of FONT_FILES) expect(sha(FONTS_DIR + f.file), f.file).toBe(sha(WEB + f.file));
  });
  it('fontFaceCss embeds every file as a data URL and is cached', () => {
    const css = fontFaceCss();
    expect(css.match(/@font-face/g)).toHaveLength(6);
    expect(css).not.toMatch(/url\((?!data:)/);
    expect(fontFaceCss()).toBe(css);
  });
});
