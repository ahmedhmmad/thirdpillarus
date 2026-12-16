import { describe, expect, it } from 'vitest';
import { CreateExportSchema, DashboardQuerySchema, PeriodSchema, refinePeriod } from './reporting';

const U1 = '00000000-0000-4000-8000-000000000001';

describe('PeriodSchema', () => {
  it('accepts the standard kinds', () => {
    for (const kind of ['month', 'd30', 'quarter', 'year']) expect(PeriodSchema.safeParse({ kind }).success).toBe(true);
  });
  it('rejects a custom range of 367 days', () => expect(PeriodSchema.safeParse({ kind: 'custom', from: '2025-01-01', to: '2026-01-02' }).success).toBe(false));
  it('accepts a custom range of 366 days', () => expect(PeriodSchema.safeParse({ kind: 'custom', from: '2025-01-01', to: '2026-01-01' }).success).toBe(true));
  it('rejects from after to', () => expect(PeriodSchema.safeParse({ kind: 'custom', from: '2026-02-02', to: '2026-02-01' }).success).toBe(false));
  it('refinePeriod rejects a future to', () => {
    const p = refinePeriod('2026-11-19');
    expect(p.safeParse({ kind: 'custom', from: '2026-11-01', to: '2026-11-20' }).success).toBe(false);
    expect(p.safeParse({ kind: 'custom', from: '2026-11-01', to: '2026-11-19' }).success).toBe(true);
  });
});

describe('DashboardQuerySchema', () => {
  it('rejects duplicate country ids', () => expect(DashboardQuerySchema.safeParse({ countryIds: [U1, U1], period: { kind: 'month' } }).success).toBe(false));
  it('accepts one country', () => expect(DashboardQuerySchema.safeParse({ countryIds: [U1], period: { kind: 'month' } }).success).toBe(true));
});

describe('CreateExportSchema', () => {
  const base = { kind: 'dashboard', countryIds: [U1], period: { kind: 'month' }, sections: ['key_figures'], lang: 'en', displayTimeZone: 'Asia/Calcutta' };
  it('accepts a dashboard export', () => expect(CreateExportSchema.safeParse(base).success).toBe(true));
  it('requires at least one section', () => expect(CreateExportSchema.safeParse({ ...base, sections: [] }).success).toBe(false));
  it('rejects an unknown time zone', () => expect(CreateExportSchema.safeParse({ ...base, displayTimeZone: 'Mars/Base' }).success).toBe(false));
  it('accepts a statement export', () => expect(CreateExportSchema.safeParse({ kind: 'statement', personId: U1, lang: 'ar', displayTimeZone: 'UTC' }).success).toBe(true));
});
