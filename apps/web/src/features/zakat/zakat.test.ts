import { describe, expect, it } from 'vitest';
import { ApiError } from '../../api/client';
import { createI18n } from '../../i18n';
import { errorKey, issueKey } from '../beneficiaries/errors';
import { oneYearAfter } from './Wakalah';
import { settingsBody } from './ZakatSettings';

const FULL = { scope: 'global', gold: '87.48', silver: '612.36', metal: 'silver', source: 'local', banu: 'no', reassess: 'adhoc', childRule: 'own_wealth_only', reason: ' r ', reference: ' f ' };

describe('settingsBody', () => {
  it('is null until every choice is made (no defaults)', () => {
    for (const k of ['metal', 'source', 'banu', 'reassess', 'childRule'] as const) expect(settingsBody({ ...FULL, [k]: '' })).toBeNull();
  });
  it('sends ad hoc as an explicit null, a country scope as its id, and trims text', () => {
    expect(settingsBody(FULL)).toMatchObject({ countryId: null, reassessMonths: null, banuHashimMayReceive: false, reason: 'r', reference: 'f', priceSource: 'local' });
    expect(settingsBody({ ...FULL, scope: 'c1', reassess: '24', banu: 'yes' })).toMatchObject({ countryId: 'c1', reassessMonths: 24, banuHashimMayReceive: true });
  });
});

describe('zakat errors', () => {
  const en = createI18n('en');
  const ar = createI18n('ar');
  it('maps the zakat API codes and Zod messages to keys that exist in both catalogs', () => {
    const keys = [
      errorKey(new ApiError(422, { error: 'no_assessment' })),
      errorKey(new ApiError(422, { error: 'no_settings' })),
      errorKey(new ApiError(422, { error: 'invalid_answers' })),
      errorKey(new ApiError(404, { error: 'person not found' })),
      errorKey(new ApiError(422, { error: 'validation_failed', issues: [{ path: ['goldNisabGrams'], message: 'must be > 0' }] })),
      issueKey(['reference'], 'String must contain at least 1 character(s)'),
    ];
    for (const k of keys) {
      expect(k).not.toBe('common.error');
      expect(en.t(k)).not.toBe(k);
      expect(ar.t(k)).not.toBe(k);
    }
  });
});

describe('oneYearAfter', () => {
  it('adds a year in UTC', () => {
    expect(oneYearAfter('2026-12-11')).toBe('2027-12-11');
    expect(oneYearAfter('2028-02-29')).toBe('2029-03-01');
  });
});
