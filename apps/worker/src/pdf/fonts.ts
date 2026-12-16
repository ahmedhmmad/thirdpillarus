import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** The worker's copies of the web's self-hosted fonts (SIL OFL 1.1). fonts.test.ts keeps them identical to apps/web/public/fonts. */
export const FONT_FILES = [
  { file: 'ibm-plex-sans-arabic-arabic-400-normal.woff2', family: 'IBM Plex Sans Arabic', weight: 400 },
  { file: 'ibm-plex-sans-arabic-arabic-700-normal.woff2', family: 'IBM Plex Sans Arabic', weight: 700 },
  { file: 'source-sans-3-latin-400-normal.woff2', family: 'Source Sans 3', weight: 400 },
  { file: 'source-sans-3-latin-700-normal.woff2', family: 'Source Sans 3', weight: 700 },
  { file: 'oswald-latin-600-normal.woff2', family: 'Oswald', weight: 600 },
  { file: 'league-spartan-latin-700-normal.woff2', family: 'League Spartan', weight: 700 },
] as const;

export const FONTS_DIR = fileURLToPath(new URL('../../assets/fonts/', import.meta.url));

let cached: string | undefined;

/** @font-face rules with base64 data URLs (the PDF page may not fetch anything). Read once, then cached. */
export function fontFaceCss(): string {
  cached ??= FONT_FILES.map((f) => {
    const b64 = readFileSync(FONTS_DIR + f.file).toString('base64');
    return `@font-face{font-family:'${f.family}';font-style:normal;font-weight:${f.weight};font-display:block;src:url(data:font/woff2;base64,${b64}) format('woff2');}`;
  }).join('\n');
  return cached;
}
