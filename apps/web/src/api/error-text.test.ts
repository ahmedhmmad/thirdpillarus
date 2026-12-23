import { describe, expect, it } from 'vitest';
import { createI18n } from '../i18n';
import { ApiError } from './client';
import { apiErrorText, refusalText } from './error-text';

describe('apiErrorText', () => {
  const en = createI18n('en');
  const ar = createI18n('ar');
  it('fills errors.<code> from params, in both languages, never the English message', () => {
    const e = new ApiError(422, { error: 'map_url_invalid', message: 'LOGS', params: { allowedHosts: ['a', 'b'] } });
    expect(apiErrorText(e, en.t)).toContain('(a, b)');
    expect(apiErrorText(e, ar.t)).not.toMatch(/LOGS|errors\./);
  });
  it('names the missing permission from the guard body', () => {
    expect(apiErrorText(new ApiError(403, { error: 'permission_denied', missingPermission: 'partners' }), en.t)).toMatch(/Partners \(System Admin or Country Manager\) permission/);
    expect(apiErrorText(new ApiError(403, { error: 'permission_denied', missingPermission: 'partners' }), ar.t)).not.toContain('partners');
  });
  it('approving a family you registered yourself: refused in EN and AR, naming who decides', () => {
    const own = new ApiError(403, { error: 'own_intake', message: 'x' });
    expect(apiErrorText(own, en.t)).toBe(en.t('errors.own_intake'));
    expect(apiErrorText(own, en.t)).toContain('Country Manager or System Admin');
    expect(apiErrorText(own, ar.t)).toContain('مدير النظام');
  });
  it('says who can do it: the roles from the guard, or worked out from the permission, in the user language', () => {
    const fromGuard = new ApiError(403, { error: 'permission_denied', missingPermission: 'intake', params: { needsRole: 'country_manager, case_worker, intake_only' } });
    expect(apiErrorText(fromGuard, en.t)).toContain(`It usually comes with: ${en.t('roles.country_manager')}, ${en.t('roles.case_worker')}, ${en.t('roles.intake_only')}. Ask a System Admin`);
    const derived = apiErrorText(new ApiError(403, { error: 'permission_denied', missingPermission: 'intake' }), ar.t);
    expect(derived).toContain(ar.t('roles.case_worker'));
    expect(derived).not.toContain('case_worker');
  });
  it('never shows a raw permission or role code: needsPermission and needsRole read as their label, in both languages', () => {
    const closed = new ApiError(409, { error: 'distribution_closed', message: 'x', params: { needsPermission: 'approve_overrides' } });
    expect(apiErrorText(closed, en.t)).toContain('Approve overrides (Country Manager or System Admin)');
    expect(apiErrorText(closed, en.t)).not.toContain('approve_overrides');
    expect(apiErrorText(closed, ar.t)).not.toContain('approve_overrides');
    expect(apiErrorText(closed, ar.t)).toContain('الموافقة على الاستثناءات');
    expect(refusalText('distribution_closed', { needsPermission: 'approve_overrides' }, ar.t)).not.toContain('approve_overrides');
    const own = new ApiError(403, { error: 'own_entry', message: 'x', params: { needsRole: 'Country Manager' } });
    expect(apiErrorText(own, en.t)).toContain('Country manager');
    expect(apiErrorText(own, ar.t)).toContain('مدير المكتب');
  });
  it('falls back by status with a next step', () => {
    expect(apiErrorText(new TypeError('x'), en.t)).toMatch(/Could not reach the server/);
    expect(apiErrorText(new ApiError(500, {}), en.t)).toMatch(/problem on our side/);
    expect(apiErrorText(new ApiError(403, {}), ar.t)).not.toMatch(/common\./);
  });
  it('words a per-item refusal from its code and params', () => {
    expect(refusalText('not_eligible_for_fund', { names: ['Mona K.', 'Hana M.'] }, en.t)).toContain('Mona K., Hana M.');
    expect(refusalText('not_eligible_for_fund', { names: 'منى' }, ar.t)).toContain('منى');
    expect(refusalText('no_such_code', {}, en.t)).toMatch(/did not accept/);
  });
});
