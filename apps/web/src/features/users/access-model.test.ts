import { defaultPermissions, withViews } from '@bms/shared';
import { describe, expect, it } from 'vitest';
import { accessGroups, accessOf, accessText, current, dutyCountries, formOf, fromRoles, isCustomised, resetToRole, setRoles, setSame, shownPermissions, toggle, toggleCountry, type CountryAccess } from './access-model';

const [GZ, EG, WB] = ['gz', 'eg', 'wb'];
const at = (countryId: string, ...roles: Parameters<typeof fromRoles>[0]): CountryAccess => ({ countryId, ...fromRoles(roles) });

describe('Edit user form', () => {
  it('one role in every country opens as one form; different ones open per country', () => {
    expect(formOf([at(GZ, 'case_worker'), at(EG, 'case_worker')]).same).toBe(true);
    const f = formOf([at(GZ, 'case_worker'), at(EG, 'view_only')]);
    expect(f.same).toBe(false);
    expect(accessOf(f)).toEqual([at(GZ, 'case_worker'), at(EG, 'view_only')]); // saving untouched changes nothing
  });
  it('ticking edit ticks view, unticking view unticks edit, reset goes back', () => {
    let f = toggle(formOf([at(GZ, 'country_manager')]), 'programs');
    expect(current(f).permissions).toEqual(expect.arrayContaining(['programs', 'programs_view']));
    expect(isCustomised(current(f))).toBe(true);
    f = toggle(f, 'programs_view');
    expect(current(f).permissions).not.toContain('programs');
    f = toggle(f, 'distributions');
    expect(current(f).permissions).toContain('distributions_view');
    f = resetToRole(f);
    expect(isCustomised(current(f))).toBe(false);
    expect(current(f).permissions).toEqual(withViews(defaultPermissions(['country_manager'])));
  });
  it('System Admin takes every country, and giving it up does not leave the person in all of them', () => {
    const had = [at(GZ, 'case_worker')];
    let f = setRoles(formOf(had), ['system_admin'], [GZ, EG, WB], had);
    expect(f.countries).toEqual([GZ, EG, WB]);
    f = setRoles(f, ['view_only'], [GZ, EG, WB], had);
    expect(f.countries).toEqual([GZ]);
    const admin = [GZ, EG, WB].map((c) => at(c, 'system_admin'));
    expect(setRoles(formOf(admin), ['case_worker'], [GZ, EG, WB], admin).countries).toEqual([]);
  });
  it('giving System Admin up again goes back to the countries that were chosen, saved or not', () => {
    const f = toggleCountry(formOf([at(GZ, 'case_worker')]), EG); // Egypt was just added, not saved yet
    const admin = setRoles(f, ['system_admin'], [GZ, EG, WB], [at(GZ, 'case_worker')]);
    expect(setRoles(admin, ['case_worker'], [GZ, EG, WB], [at(GZ, 'case_worker')]).countries).toEqual([GZ, EG]);
  });
  it('a System Admin with different access per country: an organisation-wide permission is one answer for all of them', () => {
    const f = formOf([at(GZ, 'case_worker', 'system_admin'), at(EG, 'system_admin')]);
    expect(f.same).toBe(false);
    const has = (x: typeof f, p: 'users' | 'audit') => accessOf(x).map((a) => a.permissions.includes(p));
    expect(has(toggle(f, 'users'), 'users')).toEqual([false, false]);
    expect(has(toggle(toggle(f, 'users'), 'users'), 'users')).toEqual([true, true]);
    expect(has(toggle(f, 'audit'), 'audit')).toEqual([false, true]); // any other one stays per country
  });
  it('reset, or another role, for a System Admin with different access per country: organisation-wide permissions stay one answer', () => {
    const start = formOf([at(GZ, 'case_worker', 'system_admin'), at(EG, 'system_admin')]);
    const users = (x: typeof start) => accessOf(x).map((a) => a.permissions.includes('users'));
    const off = toggle(start, 'users');
    expect(users(resetToRole(off))).toEqual([true, true]); // the defaults of the role, in both
    expect(accessOf(resetToRole(off))[1]!.permissions).toEqual(at(EG, 'system_admin').permissions);
    const more = setRoles(off, ['case_worker', 'system_admin', 'finance'], [GZ, EG], accessOf(start));
    expect(users(more)).toEqual([false, false]); // a new role in one country does not tick it again
    expect(accessOf(more)[0]!.permissions).toContain('rates');
  });
  it('picking System Admin by mistake and going back brings every country back as it was, also those not on screen', () => {
    const medic = { ...at(EG, 'case_worker'), permissions: withViews([...at(EG, 'case_worker').permissions, 'medical']) };
    const had = [at(GZ, 'case_worker'), medic];
    const f = formOf(had);
    expect([f.same, f.at]).toEqual([false, GZ]);
    const admin = setRoles(f, ['system_admin'], [GZ, EG, WB], had);
    expect(accessOf(admin).map((a) => a.countryId)).toEqual([GZ, EG, WB]);
    expect(accessOf(setRoles(admin, ['case_worker'], [GZ, EG, WB], had))).toEqual(had);
    // also when the form was split only after System Admin was picked
    const one = setRoles(formOf([at(GZ, 'case_worker')]), ['system_admin'], [GZ, EG], [at(GZ, 'case_worker')]);
    const split = { ...setSame(one, false), at: EG };
    expect(accessOf(setRoles(split, ['view_only'], [GZ, EG], [at(GZ, 'case_worker')]))).toEqual([at(GZ, 'case_worker'), at(EG, 'view_only')]);
    // but a role taken away meanwhile stays away
    const gone = setRoles({ ...admin, at: EG }, ['system_admin'], [GZ, EG, WB], had);
    expect(accessOf(setRoles({ ...gone, at: GZ }, ['case_worker'], [GZ, EG, WB], had))).toEqual([at(GZ, 'case_worker')]);
  });
  it('taking or giving up System Admin on one country\u2019s tab keeps what was ticked and unticked for the person in the others', () => {
    const but = (a: CountryAccess, off: string[], on: CountryAccess['permissions'] = []): CountryAccess => ({ ...a, permissions: withViews([...a.permissions.filter((p) => !off.includes(p)), ...on]) });
    const gaza = (f: ReturnType<typeof formOf>) => accessOf(f).find((a) => a.countryId === GZ)!;
    const had = [but(at(GZ, 'case_worker'), ['records_edit'], ['medical']), at(EG, 'case_worker')];
    const admin = setRoles({ ...formOf(had), at: EG }, ['case_worker', 'system_admin'], [GZ, EG, WB], had);
    expect(gaza(admin)).toEqual(but(at(GZ, 'case_worker', 'system_admin'), ['records_edit'], ['medical']));
    // saved and opened again, then given up on Egypt's tab
    const saved = accessOf(admin);
    const after = setRoles({ ...formOf(saved), at: EG }, ['view_only'], [GZ, EG, WB], saved);
    expect(gaza(after)).toEqual(had[0]);
    expect(accessOf(after).map((a) => a.countryId)).toEqual([GZ, EG]);
    // a view that was unticked keeps the edit away, though System Admin would bring it
    const blind = [but(at(GZ, 'case_worker'), ['programs_view']), at(EG, 'case_worker')];
    expect(gaza(setRoles({ ...formOf(blind), at: EG }, ['system_admin'], [GZ, EG], blind)).permissions.filter((p) => p.startsWith('programs'))).toEqual([]);
    // what the remaining role can never hold is left out
    const viewer = [but(at(GZ, 'system_admin', 'view_only'), [], ['intake', 'medical']), at(EG, 'system_admin')];
    expect(gaza(setRoles({ ...formOf(viewer), at: EG }, ['finance'], [GZ, EG], viewer))).toEqual(but(at(GZ, 'view_only'), [], ['medical']));
  });
  it('an organisation-wide permission unticked in one country before System Admin was picked is unticked in all, also on screen', () => {
    const had = [{ ...at(GZ, 'sharia_reviewer'), permissions: at(GZ, 'sharia_reviewer').permissions.filter((p) => p !== 'zakat_settings') }, at(EG, 'case_worker')];
    const f = setRoles({ ...formOf(had), at: EG }, ['system_admin'], [GZ, EG, WB], had);
    expect(accessOf(f).map((a) => a.permissions.includes('zakat_settings'))).toEqual([false, false, false]);
    expect(current(f).permissions).toContain('users');
  });
  it('a removed country is forgotten, and removing the last one keeps the access on screen', () => {
    const f = formOf([at(GZ, 'case_worker'), at(EG, 'view_only')]);
    const without = toggleCountry(f, EG);
    expect(accessOf(toggleCountry(without, EG))).toEqual([at(GZ, 'case_worker'), at(EG, 'case_worker')]); // as on screen, not as before
    const none = toggleCountry(without, GZ);
    expect(accessOf(none)).toEqual([]);
    expect(accessOf(toggleCountry(none, WB))).toEqual([at(WB, 'case_worker')]);
  });
  it('accessText is the same for the same access in any order', () => {
    const [a, b] = [at(GZ, 'case_worker', 'finance'), at(EG, 'view_only')];
    expect(accessText([b, { ...a, roles: [...a.roles].reverse(), permissions: [...a.permissions].reverse() }])).toBe(accessText([a, b]));
    expect(accessText([a])).not.toBe(accessText([a, b]));
  });
  it('per country: System Admin plus a country role stays apart, and dropping the admin role keeps the country role', () => {
    const had = [at(GZ, 'case_worker', 'system_admin'), at(EG, 'system_admin')];
    const f = { ...formOf(had), at: EG };
    expect(accessOf(setRoles(f, ['view_only'], [GZ, EG], had))).toEqual([at(GZ, 'case_worker'), at(EG, 'view_only')]);
  });
  it('adding a country copies the access on screen; splitting and joining keep it', () => {
    let f = toggleCountry(formOf([at(GZ, 'case_worker')]), EG);
    expect(accessOf(f)).toEqual([at(GZ, 'case_worker'), at(EG, 'case_worker')]);
    f = toggle(setSame(f, false), 'medical');
    expect(accessOf(f).map((a) => a.permissions.includes('medical'))).toEqual([true, false]);
    expect(accessOf(setSame(f, true)).map((a) => a.permissions.includes('medical'))).toEqual([true, true]);
    expect(accessOf(toggleCountry(f, GZ)).map((a) => a.countryId)).toEqual([EG]);
  });
  it('dutyCountries tells new combinations from those the person already had', () => {
    expect(dutyCountries([at(GZ, 'country_manager'), at(EG, 'country_manager')], [at(GZ, 'country_manager')])).toEqual({ all: [GZ, EG], fresh: [EG] });
  });
  it('the list groups countries with the same access and leaves out implied view permissions', () => {
    expect(accessGroups([at(GZ, 'case_worker'), at(EG, 'case_worker'), at(WB, 'finance')]).map((g) => g.countryIds)).toEqual([[GZ, EG], [WB]]);
    expect(shownPermissions(['distributions', 'distributions_view', 'programs_view'])).toEqual(['distributions', 'programs_view']);
  });
});
