import { describe, expect, it } from 'vitest';
import { createI18n } from '.';
import { roleName, rolesWithCountry } from './role-name';

const ar = createI18n('ar').t;
const en = createI18n('en').t;

describe('the Country Manager is named by the office in Arabic (owner decision, 2026-12-23)', () => {
  it('names the country when it is known, and the office alone when it is not', () => {
    expect(roleName(ar, 'country_manager', 'مصر')).toBe('مدير مكتب مصر');
    expect(roleName(ar, 'country_manager')).toBe('مدير المكتب');
    expect(roleName(ar, 'finance', 'مصر')).toBe('المالية');
    expect(roleName(en, 'country_manager', 'Egypt')).toBe('Country manager');
  });
  it('does not repeat a country the role already names', () => {
    expect(rolesWithCountry(ar, ['country_manager'], 'الضفة الغربية')).toBe('مدير مكتب الضفة الغربية');
    expect(rolesWithCountry(ar, ['country_manager', 'finance'], 'غزة')).toBe('مدير مكتب غزة, المالية · غزة');
    expect(rolesWithCountry(en, ['country_manager'], 'Egypt')).toBe('Country manager · Egypt');
  });
  it('an unknown role still shows', () => {
    expect(rolesWithCountry(en, ['new_role'], 'Egypt')).toBe('new_role · Egypt');
  });
});
