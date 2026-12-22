import { describe, expect, it } from 'vitest';
import { ApiError } from '../../api/client';
import { createI18n } from '../../i18n';
import { programError } from './program-model';

describe('programError', () => {
  const en = createI18n('en');
  const ar = createI18n('ar');
  const text = (i18n: ReturnType<typeof createI18n>, e: unknown, action: 'create' | 'patch' | 'attach' = 'create') => {
    const r = programError(e, action);
    return i18n.t(r.key, r.vars);
  };
  it('a duplicate code names the code and says to choose another, in both languages', () => {
    const e = new ApiError(409, { error: 'program_code_exists', code: 'food', message: 'English for logs' });
    expect(text(en, e)).toMatch(/"food" already exists.*different code/);
    expect(text(ar, e)).toContain('food');
    expect(text(ar, e)).not.toMatch(/programs\.err|English for logs/);
  });
  it('a forbidden write names the Edit programs permission and who to ask', () => {
    expect(text(en, new ApiError(403, { error: 'forbidden' }))).toMatch(/Edit programs permission.*System Admin/);
    expect(text(ar, new ApiError(403, { error: 'forbidden' }), 'patch')).not.toMatch(/programs\.err/);
  });
  it('unreachable server and unknown failures have their own text', () => {
    expect(text(en, new TypeError('x'))).toMatch(/Could not reach the server/);
    expect(text(en, new ApiError(500, { error: 'internal_error' }))).toMatch(/problem on our side/);
  });
});
