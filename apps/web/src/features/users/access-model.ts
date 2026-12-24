import { combinesDuties, defaultPermissions, effectivePermissions, notGivableTo, ORG_WIDE, overridesFor, PERMISSIONS, VIEW_OF, withViews, type PermissionName, type Role } from '@bms/shared';

/** What one person can do in one country, as GET /api/users answers it and PUT /api/users/:id/access takes it. */
export interface CountryAccess { countryId: string; roles: Role[]; permissions: PermissionName[] }
export interface Access { roles: Role[]; permissions: PermissionName[] }

/**
 * The Edit user form. With `same`, `shared` counts in every chosen country; otherwise each country has its own. `before`: the form
 * as it was when System Admin (every country) was picked, to go back to when it is given up again.
 */
export interface AccessForm { countries: string[]; same: boolean; shared: Access; per: Record<string, Access>; at: string; before?: AccessForm | undefined }

/** One text for the same access in whatever order, to tell whether the person has changed. */
export const accessText = (access: CountryAccess[]): string =>
  access.map((a) => `${a.countryId}|${[...a.roles].sort().join()}|${withViews(a.permissions).join()}`).sort().join('\n');

const key = (a: Access) => `${[...a.roles].sort().join()}|${a.permissions.join()}`;
export const fromRoles = (roles: Role[]): Access => ({ roles, permissions: defaultPermissions(roles) });
export const isCustomised = (a: Access): boolean => a.roles.length > 0 && a.permissions.join() !== defaultPermissions(a.roles).join();
const isAdmin = (a: Access) => a.roles.includes('system_admin');

export function formOf(access: CountryAccess[]): AccessForm {
  const per = Object.fromEntries(access.map(({ countryId, roles, permissions }) => [countryId, { roles, permissions }]));
  const first = access[0];
  return {
    countries: access.map((a) => a.countryId), per, at: first?.countryId ?? '',
    same: new Set(access.map(key)).size <= 1, shared: first ? { roles: first.roles, permissions: first.permissions } : fromRoles([]),
  };
}

export const current = (f: AccessForm): Access => (f.same ? f.shared : (f.per[f.at] ?? fromRoles([])));
export const adminForm = (f: AccessForm): boolean => (f.same ? isAdmin(f.shared) : f.countries.some((c) => isAdmin(f.per[c]!)));
/** What the form would save. */
export const accessOf = (f: AccessForm): CountryAccess[] => f.countries.map((countryId) => ({ countryId, ...(f.same ? f.shared : f.per[countryId]!) }));

const setCurrent = (f: AccessForm, a: Access): AccessForm => (f.same ? { ...f, shared: a } : { ...f, per: { ...f.per, [f.at]: a } });

/** Other roles for a country that is not on screen: what was ticked or unticked for this person alone stays, as far as the roles allow. */
function withRoles(a: Access, roles: Role[]): Access {
  const was = defaultPermissions(a.roles);
  const off = was.filter((p) => !a.permissions.includes(p));
  const on = a.permissions.filter((p) => !was.includes(p) && notGivableTo(roles, p) === null);
  return { roles, permissions: withViews([...defaultPermissions(roles).filter((p) => !off.includes(p) && !off.includes(VIEW_OF[p]!)), ...on]) };
}

/** What is organisation-wide is one answer for a System Admin: with access per country, every country follows the one on screen (`as`). */
function follow(f: AccessForm, as: Access): AccessForm {
  if (f.same || !adminForm(f)) return f;
  const held = (a: Access) => PERMISSIONS.filter((p) => (ORG_WIDE.includes(p) ? as : a).permissions.includes(p));
  return { ...f, per: Object.fromEntries(Object.entries(f.per).map(([c, a]) => [c, { ...a, permissions: held(a) }])) };
}

/**
 * New roles bring their own default permissions in the country on screen. System Admin counts in every country, so choosing it takes all of them; giving
 * it up goes back to how the form was before, or to the countries the person had another role in (`had`), so nobody ends up in
 * every country, or loses what they had in one that is not on screen, by accident.
 */
export function setRoles(f: AccessForm, roles: Role[], every: string[], had: CountryAccess[]): AccessForm {
  const next = setCurrent(f, fromRoles(roles));
  const is = roles.includes('system_admin');
  if (is === adminForm(f)) return follow(next, current(f)); // a role added in one country does not tick again, for all of them, what was unticked
  if (is) {
    const per = next.same ? next.per : Object.fromEntries(every.map((c) => {
      const a = next.per[c];
      return [c, a && c === next.at ? a : a ? withRoles(a, [...a.roles, 'system_admin']) : fromRoles(['system_admin'])];
    }));
    // One that was unticked in any country is now unticked in all of them, also in the one on screen.
    const everywhere = ORG_WIDE.filter((p) => Object.values(per).every((a) => a.permissions.includes(p)));
    return follow({ ...next, per, countries: every, before: { ...f, before: undefined } }, { roles, permissions: everywhere });
  }
  const { before } = f;
  if (next.same) {
    const countries = before?.countries ?? had.filter((a) => !isAdmin(a) || a.roles.length > 1).map((a) => a.countryId);
    return { ...next, countries, before: undefined };
  }
  const old = new Map((before ? accessOf(before) : []).map((a) => [a.countryId, a]));
  const back = (c: string): Access | null => {
    if (c === next.at) return next.per[c]!;
    const others = next.per[c]!.roles.filter((r) => r !== 'system_admin');
    const was = old.get(c);
    // Untouched since; or the form was one for all countries, which kept no other roles of its own.
    if (was && (others.length ? [...others].sort().join() === [...was.roles].sort().join() : before!.same)) return { roles: was.roles, permissions: was.permissions };
    return others.length ? withRoles(next.per[c]!, others) : null;
  };
  const kept = next.countries.flatMap((c) => { const a = back(c); return a ? [[c, a] as const] : []; });
  return { ...next, per: Object.fromEntries(kept), countries: kept.map(([c]) => c), before: undefined };
}

/** Ticking edit ticks view; unticking view unticks edit. */
export function toggle(f: AccessForm, p: PermissionName): AccessForm {
  const a = current(f);
  const permissions = a.permissions.includes(p) ? a.permissions.filter((x) => x !== p && VIEW_OF[x] !== p) : withViews([...a.permissions, p]);
  const next = setCurrent(f, { ...a, permissions });
  return follow(next, current(next));
}

export function resetToRole(f: AccessForm): AccessForm {
  const next = setCurrent(f, fromRoles(current(f).roles));
  return follow(next, current(next));
}

export function toggleCountry(f: AccessForm, c: string): AccessForm {
  if (!f.countries.includes(c)) {
    return { ...f, countries: [...f.countries, c], at: f.same ? f.at : c, per: f.same ? f.per : { ...f.per, [c]: current(f) } };
  }
  const countries = f.countries.filter((x) => x !== c);
  // The last one: what is on screen stays, for the country chosen next.
  if (!countries.length) return { countries, same: true, shared: current(f), per: {}, at: '' };
  const per = Object.fromEntries(Object.entries(f.per).filter(([x]) => x !== c));
  return { ...f, countries, per, at: f.at === c ? countries[0]! : f.at };
}

/** Splitting starts every country from the shared access; joining takes the country on screen for all of them. */
export function setSame(f: AccessForm, same: boolean): AccessForm {
  if (same) return { ...f, same, shared: current(f) };
  return { ...f, same, per: Object.fromEntries(f.countries.map((c) => [c, f.shared])), at: f.countries[0] ?? '' };
}

/** Countries where the person could register, approve and pay a family alone; `fresh` only those where they could not before. */
export function dutyCountries(next: CountryAccess[], had: CountryAccess[]): { all: string[]; fresh: string[] } {
  const all = next.filter((a) => combinesDuties(a.permissions)).map((a) => a.countryId);
  const before = new Set(had.filter((a) => combinesDuties(a.permissions)).map((a) => a.countryId));
  return { all, fresh: all.filter((c) => !before.has(c)) };
}

/** One line per different access, for the user list: `{ roles, permissions, countryIds }`. */
export function accessGroups(access: CountryAccess[]): Array<Access & { countryIds: string[] }> {
  const groups = new Map<string, Access & { countryIds: string[] }>();
  for (const a of access) {
    const g = groups.get(key(a)) ?? { roles: a.roles, permissions: a.permissions, countryIds: [] };
    g.countryIds.push(a.countryId);
    groups.set(key(a), g);
  }
  return [...groups.values()];
}

/** Held permissions without the view ones an edit permission already says. */
export const shownPermissions = (perms: PermissionName[]): PermissionName[] => {
  const implied = new Set(perms.map((p) => VIEW_OF[p]));
  return perms.filter((p) => !implied.has(p));
};

/** What goes with `p` when it is taken away: the edit permission of a view, and a view that only came with its edit. */
export function lostWith(a: Access, p: PermissionName): PermissionName[] {
  const left = effectivePermissions(a.roles, [...overridesFor(a.roles, a.permissions).filter((o) => o.permission !== p), { permission: p, effect: 'revoke' }]);
  return a.permissions.filter((x) => x !== p && !left.includes(x));
}
