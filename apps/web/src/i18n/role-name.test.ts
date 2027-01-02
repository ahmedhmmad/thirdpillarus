import { describe, expect, it } from 'vitest';
import { createI18n } from '.';
import { roleName, rolesWithCountry } from './role-name';

const ar = createI18n('ar').t;
const en = createI18n('en').t;

describe('a role never names a country; the country stands beside it (owner decision, 2027-01-02)', () => {
  it('the Country Manager is "office manager" in Arabic, whatever the country', () => {
    expect(roleName(ar, 'country_manager')).toBe('مدير مكتب');
    expect(roleName(ar, 'finance')).toBe('المالية');
    expect(roleName(en, 'country_manager')).toBe('Country manager');
  });
  it('shows the country beside the roles held in it', () => {
    expect(rolesWithCountry(ar, ['country_manager'], 'الضفة الغربية')).toBe('مدير مكتب · الضفة الغربية');
    expect(rolesWithCountry(ar, ['country_manager', 'finance'], 'غزة')).toBe('مدير مكتب, المالية · غزة');
    expect(rolesWithCountry(en, ['country_manager'], 'Egypt')).toBe('Country manager · Egypt');
  });
  it('an unknown role still shows', () => {
    expect(rolesWithCountry(en, ['new_role'], 'Egypt')).toBe('new_role · Egypt');
  });
});
