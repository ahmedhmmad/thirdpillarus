import { describe, expect, it } from 'vitest';
import { ApiError } from '../../api/client';
import { fileProblem } from './Documents';
import { errorKey, issueKey } from './errors';
import { zakatKey } from './zakat';
import { createI18n } from '../../i18n';

describe('zakatKey', () => {
  it('shows the API outcome, and never derives eligible', () => {
    expect(zakatKey('eligible')).toBe('intake.zakat.outcome.eligible');
    expect(zakatKey('eligible', true)).toBe('intake.zakat.outcome.needs_review');
    expect(zakatKey('something_new')).toBe('intake.zakat.outcome.needs_review');
    expect(zakatKey(null)).toBe('beneficiaries.zakat.none');
  });
});

describe('fileProblem', () => {
  it('accepts jpeg, png, webp and pdf up to 10 MB and refuses the rest', () => {
    expect(fileProblem({ type: 'image/webp', size: 10 * 1024 * 1024 })).toBeNull();
    expect(fileProblem({ type: 'image/gif', size: 5 })).toBe('beneficiaries.docs.errType');
    expect(fileProblem({ type: 'application/pdf', size: 10 * 1024 * 1024 + 1 })).toBe('beneficiaries.docs.errSize');
    expect(fileProblem({ type: 'application/pdf', size: 0 })).toBe('beneficiaries.docs.errEmpty');
  });
});

describe('error mapping', () => {
  const en = createI18n('en');
  const ar = createI18n('ar');
  const codes = ['invalid_id_number', 'name_required', 'head_deceased', 'minor_cannot_sign', 'not_guardian_of_minor', 'inactive_document_type', 'not_pending_upload', 'content_type_mismatch', 'size_mismatch', 'not_uploaded', 'possible_duplicate', 'wakalah already revoked', 'no id number on file'];
  it('maps every API code to a key that exists in both catalogs, never raw English', () => {
    for (const c of codes) {
      const k = errorKey(new ApiError(409, { error: c }));
      expect(k).not.toBe('common.error');
      expect(en.t(k)).not.toBe(k);
      expect(ar.t(k)).not.toBe(k);
    }
  });
  it('maps statuses and Zod messages', () => {
    expect(errorKey(new ApiError(404, { error: 'household not found' }))).toBe('beneficiaries.err.notFound');
    expect(errorKey(new ApiError(403, {}))).toBe('common.forbidden');
    expect(errorKey(new ApiError(500, {}))).toBe('common.error');
    expect(errorKey(new ApiError(422, { error: 'validation_failed', issues: [{ path: ['phone'], message: 'invalid phone number' }] }))).toBe('beneficiaries.err.phone');
    expect(issueKey(['x'], 'whatever the server says')).toBe('beneficiaries.err.invalid');
  });
});
