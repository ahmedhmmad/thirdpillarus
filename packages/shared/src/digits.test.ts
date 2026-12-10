import { describe, expect, it } from 'vitest';
import { normalizeDigits } from './digits';

describe('normalizeDigits', () => {
  it('converts Arabic-Indic digits and decimal separator', () => {
    expect(normalizeDigits('٣٫٥')).toBe('3.5');
  });
  it('converts Persian digits', () => {
    expect(normalizeDigits('۱۲')).toBe('12');
  });
  it('removes the Arabic thousands separator', () => {
    expect(normalizeDigits('١٢٬٣٤٥٫٦')).toBe('12345.6');
  });
  it('leaves ASCII untouched and handles all ten digits', () => {
    expect(normalizeDigits('1.50')).toBe('1.50');
    expect(normalizeDigits('٠١٢٣٤٥٦٧٨٩')).toBe('0123456789');
    expect(normalizeDigits('۰۱۲۳۴۵۶۷۸۹')).toBe('0123456789');
  });
});
