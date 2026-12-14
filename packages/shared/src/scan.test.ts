import { describe, expect, it } from 'vitest';
import { classifyScan, decideFund, extractToken, type ScanFacts, type ScanResult } from './scan';
import { SCAN_RESULTS } from './schemas/distributions';
import vectors from './scan-vectors.json';

describe('decideFund', () => {
  it('follows the rule', () => {
    expect(decideFund('zakat_only', false)).toBeNull();
    expect(decideFund('zakat_only', true)).toBe('zakat');
    expect(decideFund('zakat_and_sadaqah', false)).toBe('sadaqah');
    expect(decideFund('zakat_and_sadaqah', true)).toBe('zakat');
    expect(decideFund('sadaqah_only', true)).toBe('sadaqah');
    expect(decideFund('sadaqah_only', false)).toBe('sadaqah');
  });
});

describe('extractToken', () => {
  it('takes the raw token, or the last path segment of a URL', () => {
    expect(extractToken('tp1.abc')).toBe('tp1.abc');
    expect(extractToken('  tp1.abc\n')).toBe('tp1.abc');
    expect(extractToken('https://x.example/id/tp1.abc')).toBe('tp1.abc');
    expect(extractToken('https://x.example/id/tp1.abc/?a=1#b')).toBe('tp1.abc');
  });
});

describe('classifyScan golden vectors', () => {
  const list = vectors as { name: string; facts: ScanFacts; expected: ScanResult }[];
  it('covers every result code', () => {
    expect(new Set(list.map((v) => v.expected.result))).toEqual(new Set(SCAN_RESULTS));
  });
  for (const v of list) it(v.name, () => expect(classifyScan(v.facts)).toEqual(v.expected));
});
