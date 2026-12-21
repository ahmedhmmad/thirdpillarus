/** UTF-8 byte order mark: Excel then opens Arabic text correctly. */
export const CSV_BOM = String.fromCharCode(0xfeff);

/**
 * One CSV cell, RFC 4180 quoting. With `text` (free text from users or the public form, which is untrusted) a cell starting with
 * = + - @ (also the full-width forms), a tab or a carriage return gets a ' in front, so a spreadsheet never runs it as a formula. Leave `text` off for
 * numbers, which can legitimately start with -.
 */
export function csvCell(v: string, text = false): string {
  const s = text && /^[=+\-@\t\r\uFF1D\uFF0B\uFF0D\uFF20]/.test(v) ? `'${v}` : v;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** BOM, then the lines joined by CRLF with a final CRLF. */
export const csvDocument = (lines: string[]): string => `${CSV_BOM}${lines.join('\r\n')}\r\n`;
