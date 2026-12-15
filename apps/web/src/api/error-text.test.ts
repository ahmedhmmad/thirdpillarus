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
    expect(apiErrorText(new ApiError(403, { error: 'permission_denied', missingPermission: 'partners' }), en.t)).toMatch(/partners permission/);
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
