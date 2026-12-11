import { describe, expect, it } from 'vitest';
import { ZakatSettingsInputSchema } from './zakat';

const ok = {
  countryId: null,
  goldNisabGrams: '87.48',
  silverNisabGrams: '612.36',
  thresholdMetal: 'gold',
  priceSource: 'global',
  banuHashimMayReceive: false,
  reassessMonths: 12,
  childRule: 'follow_guardian',
  reason: 'Annual review',
  reference: 'Fatwa 12/2026',
};

const omit = (o: Record<string, unknown>, k: string): Record<string, unknown> => Object.fromEntries(Object.entries(o).filter(([key]) => key !== k));

describe('ZakatSettingsInputSchema', () => {
  it('accepts a complete settings payload', () => {
    expect(ZakatSettingsInputSchema.safeParse(ok).success).toBe(true);
  });
  it('allows reassessMonths null (ad hoc) but not absent', () => {
    expect(ZakatSettingsInputSchema.safeParse({ ...ok, reassessMonths: null }).success).toBe(true);
    const rest = omit(ok, 'reassessMonths');
    expect(ZakatSettingsInputSchema.safeParse(rest).success).toBe(false);
  });
  it('rejects a missing childRule', () => {
    const rest = omit(ok, 'childRule');
    expect(ZakatSettingsInputSchema.safeParse(rest).success).toBe(false);
  });
  it('rejects every other missing field and bad values', () => {
    for (const k of Object.keys(ok)) {
      const rest = omit(ok, k);
      expect(ZakatSettingsInputSchema.safeParse(rest).success, k).toBe(false);
    }
    expect(ZakatSettingsInputSchema.safeParse({ ...ok, reassessMonths: 9 }).success).toBe(false);
  });
});
