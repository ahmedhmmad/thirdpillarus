import type { TFunction } from 'i18next';

/** A role's name. It never names a country: screens show the country beside it. */
export const roleName = (t: TFunction, role: string): string => t(`roles.${role}`, { defaultValue: role });

/** "Role, Role · Country" */
export const rolesWithCountry = (t: TFunction, roles: readonly string[], country: string): string =>
  `${roles.map((r) => roleName(t, r)).join(', ')} · ${country}`;
