import { describe, expect, it } from 'vitest';
import { asksCash, asksChildren, fitExtrasOf } from './program-fit';

describe('fitExtrasOf', () => {
  it('follows the program settings, not its code', () => {
    expect(fitExtrasOf({ chooseChildren: true, extraCashDetails: false })).toBe('orphan');
    expect(fitExtrasOf({ chooseChildren: false, extraCashDetails: true })).toBe('general_cash');
    expect(fitExtrasOf({ chooseChildren: false, extraCashDetails: false })).toBeNull();
  });
  it('both settings on asks both', () => {
    const e = fitExtrasOf({ chooseChildren: true, extraCashDetails: true });
    expect(e).toBe('both');
    expect([asksChildren(e), asksCash(e)]).toEqual([true, true]);
    expect([asksChildren('orphan'), asksCash('orphan'), asksChildren('general_cash'), asksCash('general_cash')]).toEqual([true, false, false, true]);
  });
});
