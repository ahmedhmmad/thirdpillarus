import { describe, expect, it } from 'vitest';
import { statementLang } from './ledger.controller';
import { parseMemo } from './money-read.service';

describe('statementLang (Accept-Language)', () => {
  it.each([
    [undefined, 'en'], ['', 'en'], ['ar', 'ar'], ['ar-JO,en;q=0.8', 'ar'], ['en-US,ar;q=0.9', 'en'], ['fr,ar;q=0.5,en;q=0.4', 'ar'],
    ['en;q=0.2,ar;q=0.7', 'ar'], ['ar;q=0,en', 'en'], ['de', 'en'], ['AR', 'ar'],
  ])('%s -> %s', (header, lang) => {
    expect(statementLang(header)).toBe(lang);
  });
});

describe('parseMemo', () => {
  it('keeps the known string fields and drops the rest', () => {
    expect(parseMemo(JSON.stringify({ receivedOn: '2026-11-01', note: 'n', extra: 'x', reason: 5 }))).toEqual({ receivedOn: '2026-11-01', note: 'n' });
    expect(parseMemo(JSON.stringify({ fromRateId: null, toRateId: 'r', fromUsdPerUnit: '1' }))).toEqual({ fromRateId: null, toRateId: 'r', fromUsdPerUnit: '1' });
  });
  it('is null for no memo or text that is not a JSON object', () => {
    expect(parseMemo(null)).toBeNull();
    expect(parseMemo('not json')).toBeNull();
    expect(parseMemo('[1]')).toBeNull();
    expect(parseMemo('"s"')).toBeNull();
  });
});
