import { describe, expect, it } from 'vitest';
import ar from './i18n/ar.json';
import en from './i18n/en.json';
import { PERMISSIONS } from './permissions';

describe('permissionLabels', () => {
  it('has an en and an ar label for every permission code', () => {
    for (const p of PERMISSIONS) {
      expect((en.permissionLabels as Record<string, string>)[p], `en ${p}`).toBeTruthy();
      expect((ar.permissionLabels as Record<string, string>)[p], `ar ${p}`).toMatch(/[\u0600-\u06FF]/);
    }
  });
  it('has no extra labels', () => {
    for (const k of Object.keys(en.permissionLabels)) expect(PERMISSIONS as readonly string[]).toContain(k);
    expect(Object.keys(ar.permissionLabels).sort()).toEqual(Object.keys(en.permissionLabels).sort());
  });
});
