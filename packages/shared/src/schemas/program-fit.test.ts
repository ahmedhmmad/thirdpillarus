import { describe, expect, it } from 'vitest';
import { fitExtrasOf } from './program-fit';

describe('fitExtrasOf', () => {
  it('matches the exact program codes only', () => {
    expect(fitExtrasOf('general_cash')).toBe('general_cash');
    expect(fitExtrasOf('CASH')).toBe('general_cash');
    expect(fitExtrasOf('ORPH')).toBe('orphan');
    expect(fitExtrasOf('orphan')).toBe('orphan');
    expect(fitExtrasOf('general_cash_gz')).toBeNull();
    expect(fitExtrasOf('orphanage_repairs')).toBeNull();
  });
});
