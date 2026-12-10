const ARABIC_INDIC_ZERO = 0x0660;
const PERSIAN_ZERO = 0x06f0;

/**
 * Converts Arabic-Indic and Persian digits to ASCII, the Arabic decimal
 * separator to '.', and removes the Arabic thousands separator.
 */
export function normalizeDigits(s: string): string {
  let out = '';
  for (const ch of s) {
    const cp = ch.codePointAt(0)!;
    if (cp >= ARABIC_INDIC_ZERO && cp <= ARABIC_INDIC_ZERO + 9) {
      out += String(cp - ARABIC_INDIC_ZERO);
    } else if (cp >= PERSIAN_ZERO && cp <= PERSIAN_ZERO + 9) {
      out += String(cp - PERSIAN_ZERO);
    } else if (ch === '٫') {
      out += '.';
    } else if (ch === '٬') {
      // thousands separator: dropped
    } else {
      out += ch;
    }
  }
  return out;
}
