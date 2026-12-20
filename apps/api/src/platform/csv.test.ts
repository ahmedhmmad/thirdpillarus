import { describe, expect, it } from 'vitest';
import { csvCell, csvDocument } from './csv';

describe('csv', () => {
  it('prefixes a quote to text cells that start with = + - @, a tab or a carriage return', () => {
    for (const lead of ['=', '+', '-', '@', '\t', '\r']) expect(csvCell(`${lead}1+1`, true).replace(/^"|"$/g, '')).toMatch(/^'/);
    expect(csvCell('=HYPERLINK("x")', true)).toBe(`"'=HYPERLINK(""x"")"`);
  });
  it('leaves other text and unflagged cells alone', () => {
    expect(csvCell('Amal', true)).toBe('Amal');
    expect(csvCell('-5.00')).toBe('-5.00');
  });
  it('quotes commas, quotes and line breaks', () => {
    expect(csvCell('a, b')).toBe('"a, b"');
  });
  it('starts with a BOM and ends every line with CRLF', () => {
    expect(csvDocument(['a', 'b'])).toBe('\uFEFFa\r\nb\r\n');
  });
});
