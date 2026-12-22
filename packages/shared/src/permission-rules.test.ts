import { describe, expect, it } from 'vitest';
import {
  combinesDuties, defaultPermissions, effectivePermissions, LOCKED, namedPermission, notGivableTo, overridesFor, PERMISSIONS, ROLE_LIMIT, ROLE_PERMISSIONS, ROLES, rolesHolding, withViews,
  type PermissionName, type Role,
} from './permissions';

const eff = (roles: Role[], grant: PermissionName[] = [], revoke: PermissionName[] = []) =>
  effectivePermissions(roles, [...grant.map((permission) => ({ permission, effect: 'grant' as const })), ...revoke.map((permission) => ({ permission, effect: 'revoke' as const }))]);

describe('naming what is missing', () => {
  it('a page that View opens asks for View, not for Edit', () => {
    expect(namedPermission(['distributions', 'distributions_view'])).toBe('distributions_view');
    expect(namedPermission(['programs', 'beneficiaries', 'programs_view'])).toBe('programs_view');
    expect(namedPermission(['locations', 'distributions'])).toBe('locations');
    expect(namedPermission(['distributions'])).toBe('distributions');
  });
  it('the roles that bring a view include those that bring its edit', () => {
    expect(rolesHolding('distributions_view')).toEqual(['system_admin', 'country_manager', 'case_worker']);
    expect(rolesHolding('distributions')).toEqual(['country_manager', 'case_worker']);
    expect(rolesHolding('programs_view')).toEqual(['system_admin', 'country_manager', 'case_worker']);
    expect(rolesHolding('programs')).toEqual(['system_admin']); // anyone else is given it per person
    expect(notGivableTo(['country_manager'], 'programs')).toBeNull();
    expect(rolesHolding('medical')).toEqual([]);
  });
});

describe('view and edit are separate', () => {
  it('holding the edit permission always includes the view one', () => {
    expect(eff(['case_worker'])).toEqual(expect.arrayContaining(['distributions', 'distributions_view']));
    expect(eff(['case_worker'], ['programs'])).toEqual(expect.arrayContaining(['programs', 'programs_view']));
    expect(eff(['country_manager'], ['programs'])).toContain('programs_view');
  });
  it('edit can be taken away and view kept', () => {
    const p = eff(['case_worker'], ['distributions_view'], ['distributions']);
    expect(p).toContain('distributions_view');
    expect(p).not.toContain('distributions');
  });
  it('taking view away takes edit away too', () => {
    const p = eff(['case_worker'], [], ['distributions_view']);
    expect(p).not.toContain('distributions_view');
    expect(p).not.toContain('distributions');
  });
  it('withViews adds the view of every edit', () => {
    expect(withViews(['programs', 'records_edit']).sort()).toEqual(['programs', 'programs_view', 'records', 'records_edit']);
  });
});

describe('what may be given to whom', () => {
  it('programs may be given to a case worker, document types and zakat settings may not', () => {
    expect(notGivableTo(['case_worker'], 'programs')).toBeNull();
    expect(notGivableTo(['case_worker'], 'document_types')).toEqual({ onlyRoles: ['system_admin'] });
    expect(notGivableTo(['country_manager'], 'zakat_settings')).toEqual({ onlyRoles: ['system_admin', 'sharia_reviewer'] });
    expect(eff(['case_worker'], ['document_types', 'zakat_settings', 'users'])).toEqual(defaultPermissions(['case_worker']));
  });
  it('View only and Intake only have a ceiling', () => {
    const can = (r: Role) => PERMISSIONS.filter((p) => notGivableTo([r], p) === null).sort();
    expect(can('view_only')).toEqual(['beneficiaries', 'dashboard', 'export', 'medical', 'records']);
    expect(can('intake_only')).toEqual(['dashboard', 'intake', 'invitations']);
    expect(notGivableTo(['view_only'], 'distributions')).toEqual({ limitedRole: 'view_only' });
    expect(eff(['view_only'], ['distributions', 'export'])).toEqual([...defaultPermissions(['view_only']), 'export']);
  });
  it('a second role lifts the ceiling', () => {
    expect(notGivableTo(['view_only', 'case_worker'], 'export')).toBeNull();
    expect(notGivableTo(['view_only', 'case_worker'], 'locations')).toBeNull();
  });
  it('no role default breaks a lock or a ceiling', () => {
    for (const r of ROLES) for (const p of ROLE_PERMISSIONS[r]) {
      if (LOCKED[p]) expect(LOCKED[p], `${r} ${p}`).toContain(r);
      if (ROLE_LIMIT[r]) expect(ROLE_LIMIT[r], `${r} ${p}`).toContain(p);
    }
  });
});

describe('overridesFor: ticks to overrides', () => {
  it('needs no override for the role defaults', () => {
    for (const r of ROLES) expect(overridesFor([r], defaultPermissions([r]))).toEqual([]);
  });
  it('adding programs to a case worker is one grant', () => {
    expect(overridesFor(['case_worker'], [...defaultPermissions(['case_worker']), 'programs'])).toEqual([{ permission: 'programs', effect: 'grant' }]);
  });
  it('every single tick change from the defaults comes back out as exactly those ticks', () => {
    for (const r of ROLES) {
      const base = defaultPermissions([r]);
      for (const p of PERMISSIONS) {
        if (notGivableTo([r], p) !== null) continue;
        const wanted = base.includes(p) ? withViews(base.filter((x) => x !== p)) : withViews([...base, p]);
        expect(effectivePermissions([r], overridesFor([r], wanted)), `${r} ${p}`).toEqual(wanted);
      }
      expect(effectivePermissions([r], overridesFor([r], [])), `${r} nothing`).toEqual([]);
    }
  });
});

describe('combinesDuties', () => {
  it('intake, log assistance and approve together; or distributions and approve', () => {
    expect(combinesDuties(['intake', 'assistance_log', 'approve_applications'])).toBe(true);
    expect(combinesDuties(['distributions', 'approve_applications'])).toBe(true);
    expect(combinesDuties(['intake', 'approve_applications'])).toBe(false);
    expect(combinesDuties(['distributions_view', 'approve_applications'])).toBe(false);
    expect(combinesDuties(defaultPermissions(['case_worker']))).toBe(false);
    expect(combinesDuties(defaultPermissions(['system_admin']))).toBe(false);
  });
});
