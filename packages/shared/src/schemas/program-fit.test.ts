import { describe, expect, it } from 'vitest';
import { fitExtrasOf } from './program-fit';

describe('fitExtrasOf', () => {
  it('follows the program settings, not its code', () => {
    expect(fitExtrasOf({ chooseChildren: true, extraCashDetails: false })).toBe('orphan');
    expect(fitExtrasOf({ chooseChildren: false, extraCashDetails: true })).toBe('general_cash');
    expect(fitExtrasOf({ chooseChildren: false, extraCashDetails: false })).toBeNull();
  });
});
