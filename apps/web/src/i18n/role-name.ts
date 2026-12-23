import type { TFunction } from 'i18next';

/**
 * A role's name for one country. In Arabic a Country Manager is named by the office: "مدير مكتب مصر".
 * Without a country (a role held in several, or a general message) it is the general name: "مدير المكتب".
 */
export const roleName = (t: TFunction, role: string, country?: string): string =>
  role === 'country_manager' && country ? t('roles.country_manager_of', { country }) : t(`roles.${role}`, { defaultValue: role });

/** "Role, Role · Country"; the country is left out when every role already names it. */
export function rolesWithCountry(t: TFunction, roles: readonly string[], country: string): string {
  const names = roles.map((r) => roleName(t, r, country));
  const text = names.join(', ');
  return names.length > 0 && names.every((n) => n.includes(country)) ? text : `${text} · ${country}`;
}
