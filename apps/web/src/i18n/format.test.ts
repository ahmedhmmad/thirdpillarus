import { describe, expect, it } from 'vitest';
import { Money } from '@bms/shared';
import { formatDate, formatDay, formatMoney, formatNumber } from './format';

describe('formatMoney', () => {
  it('JOD 12.345 in ar has no Arabic-Indic digits and shows 12.345', () => {
    const s = formatMoney(Money.parse('12.345', 'JOD'), 'ar');
    expect(s).not.toMatch(/[٠-٩]/);
    expect(s).toContain('12.345');
  });
  it('groups integer part exactly without floats', () => {
    expect(formatMoney(Money.parse('12345678901234567.89', 'USD'), 'en')).toContain('12,345,678,901,234,567.89');
    expect(formatMoney(Money.parse('-1234.50', 'EGP'), 'ar')).toMatch(/-1,234\.50/);
  });
});

describe('formatNumber', () => {
  it('uses Latin digits for ar', () => {
    expect(formatNumber(1234567, 'ar')).not.toMatch(/[٠-٩]/);
    expect(formatNumber(1234567, 'ar')).toMatch(/1.234.567/);
  });
});

describe('formatDay', () => {
  it('writes the day first, as the mockup does', () => {
    expect(formatDay('2026-02-14', 'en')).toBe('14 Feb 2026');
    expect(formatDay('2026-09-01', 'en')).toBe('01 Sep 2026');
    expect(formatDay('2026-09-01', 'ar')).toBe('1 سبتمبر 2026');
  });
});

describe('formatDate', () => {
  const d = new Date('2026-03-01T22:30:00Z');
  it('labels Gaza time when viewer zone differs', () => {
    const s = formatDate(d, 'Asia/Gaza', 'America/New_York', 'en');
    expect(s).toContain('(Gaza time)');
    expect(s).toBe('02 Mar 2026, 00:30 (Gaza time)');
  });
  it('has no label when zones match, and Latin digits in ar', () => {
    expect(formatDate(d, 'Asia/Gaza', 'Asia/Gaza', 'en')).not.toContain('Gaza');
    const ar = formatDate(d, 'Asia/Gaza', 'America/New_York', 'ar');
    expect(ar).not.toMatch(/[٠-٩]/);
    expect(ar).toContain('غزة');
  });
});
