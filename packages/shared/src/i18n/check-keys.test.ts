import { describe, expect, it } from 'vitest';
import { checkKeys } from '../../../../scripts/check-i18n-keys';
import ar from './ar.json';
import en from './en.json';

describe('check-i18n-keys', () => {
  it('missing ar key fails the check script', () => {
    const r = checkKeys({ a: { b: 'x' } }, { a: { b: 'x', c: 'y' } });
    expect(r.ok).toBe(false);
    expect(r.missingInAr).toEqual(['a.c']);
  });
  it('missing en key fails', () => {
    const r = checkKeys({ a: 'x', b: 'y' }, { a: 'x' });
    expect(r.ok).toBe(false);
    expect(r.missingInEn).toEqual(['b']);
  });
  it('shipped catalogs are in sync', () => {
    expect(checkKeys(ar, en).ok).toBe(true);
  });
});
