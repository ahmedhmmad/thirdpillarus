import { describe, expect, it } from 'vitest';
import { EG, financeMe, GZ } from '../../e2e/helpers';
import type { Me } from '../features/auth/me';
import { canPickAll, initialScope, resolveWorkspace, screenCountry, workspaceKey } from './workspace-model';

const FOREIGN = '99999999-9999-4999-8999-999999999999';
const c = (countryId: string, code: string, permissions: string[] = ['beneficiaries']) => ({ countryId, code, roles: ['x'], permissions });
const two = { ...financeMe, locale: 'en', countries: [c(EG, 'EG'), c(GZ, 'GZ')] } as Me;
const one = { ...financeMe, locale: 'en', countries: [c(GZ, 'GZ')] } as Me;

describe('workspaceKey', () => {
  it('is per user', () => expect(workspaceKey('u1')).toBe('bms.workspace.u1'));
});

describe('canPickAll', () => {
  it('needs two or more countries', () => {
    expect(canPickAll(two)).toBe(true);
    expect(canPickAll(one)).toBe(false);
  });
});

describe('resolveWorkspace', () => {
  it('with nothing stored, starts at All countries for two or more countries, else the one country', () => {
    expect(resolveWorkspace(two, null, null)).toBe('all');
    expect(resolveWorkspace(one, null, null)).toBe(GZ);
  });
  it('a stored id the user does not hold resolves to the default', () => {
    expect(resolveWorkspace(two, FOREIGN, null)).toBe('all');
    expect(resolveWorkspace(one, EG, null)).toBe(GZ);
  });
  it('a stored id the user holds is kept', () => {
    expect(resolveWorkspace(two, GZ, null)).toBe(GZ);
  });
  it("a stored 'all' is kept only for a user with two or more countries", () => {
    expect(resolveWorkspace(two, 'all', null)).toBe('all');
    expect(resolveWorkspace(one, 'all', null)).toBe(GZ);
  });
  it('a linked id the user holds beats the stored one; a linked foreign id is ignored', () => {
    expect(resolveWorkspace(two, EG, GZ)).toBe(GZ);
    expect(resolveWorkspace(two, 'all', GZ)).toBe(GZ);
    expect(resolveWorkspace(two, GZ, FOREIGN)).toBe(GZ);
    expect(resolveWorkspace(one, null, EG)).toBe(GZ);
  });
  it('a linked "all" is not a country and is ignored', () => {
    expect(resolveWorkspace(two, GZ, 'all')).toBe(GZ);
  });
});

describe('screenCountry', () => {
  const allowed = [c(EG, 'EG')];
  it("'all' asks the user to pick a country", () => expect(screenCountry('all', allowed)).toEqual({ kind: 'pick' }));
  it('an allowed country is ok', () => expect(screenCountry(EG, allowed)).toEqual({ kind: 'ok', country: allowed[0] }));
  it('a held but unpermitted country is forbidden', () => expect(screenCountry(GZ, allowed)).toEqual({ kind: 'forbidden' }));
  it('with no allowed country at all, it is forbidden', () => expect(screenCountry(EG, [])).toEqual({ kind: 'forbidden' }));
});

describe('initialScope (ruling A: Rates and Zakat settings)', () => {
  it('starts at the workspace country for a 2+ country user who holds the permission there', () => {
    expect(initialScope(two, GZ, [c(GZ, 'GZ')])).toBe(GZ);
  });
  it('keeps global for a one-country user, for all countries, or where the permission is not held', () => {
    expect(initialScope(one, GZ, [c(GZ, 'GZ')])).toBe('global');
    expect(initialScope(two, 'all', [c(GZ, 'GZ')])).toBe('global');
    expect(initialScope(two, EG, [c(GZ, 'GZ')])).toBe('global');
  });
});
