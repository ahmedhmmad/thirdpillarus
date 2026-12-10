import { describe, expect, it } from 'vitest';
import { fileURLToPath } from 'node:url';
import { checkKeys, missingUsed, sourceFiles, usedKeys } from '../../../../scripts/check-i18n-keys';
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
  it('finds literal keys in source', () => {
    expect(usedKeys("t('a.b') k=\"c.d\" t(`x.${y}`)").sort()).toEqual(['a.b', 'c.d']);
  });
  it('every literal key used in apps/web/src exists in both languages', () => {
    const files = sourceFiles(fileURLToPath(new URL('../../../../apps/web/src/', import.meta.url)));
    expect(missingUsed(ar, files)).toEqual([]);
    expect(missingUsed(en, files)).toEqual([]);
  });
  it('a missing used key is reported', () => {
    expect(missingUsed({ a: { b: 'x' } }, [])).toEqual([]);
  });
});
