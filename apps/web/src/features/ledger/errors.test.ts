import { describe, expect, it } from 'vitest';
import { ApiError } from '../../api/client';
import { createI18n } from '../../i18n';
import { noWakalahText } from './errors';

describe('noWakalahText (R23)', () => {
  const en = createI18n('en');
  const ar = createI18n('ar');
  const text = (i18n: ReturnType<typeof createI18n>, lang: 'en' | 'ar', body: object) => {
    const r = noWakalahText(new ApiError(422, { error: 'no_wakalah', message: 'English for logs', ...body }), lang, (k) => i18n.t(k));
    return i18n.t(r!.key, r!.vars);
  };

  it('says the wakalah was revoked, when, and that a new one is needed', () => {
    expect(text(en, 'en', { reason: 'revoked_since', wakalahId: 'w', revokedOn: '2026-12-05', date: '2026-12-04' }))
      .toBe("This person's wakalah was revoked on Dec 5, 2026, so zakat can no longer be held for them. Record a new wakalah first.");
    const a = text(ar, 'ar', { reason: 'revoked_since', revokedOn: '2026-12-05', date: '2026-12-04' });
    expect(a).toMatch(/^أُلغيت وكالة هذا الشخص بتاريخ .*2026/);
    expect(a).not.toMatch(/[٠-٩]/);
  });

  it('when a newer wakalah exists, says the date is before it starts instead of asking for a new wakalah', () => {
    const body = { reason: 'revoked_since', revokedOn: '2026-12-05', date: '2026-12-04', newerWakalahFrom: '2026-12-10' };
    expect(text(en, 'en', body)).toBe("The wakalah in force on Dec 4, 2026 was revoked on Dec 5, 2026, and this person's current wakalah starts on Dec 10, 2026, "
      + 'after that date. Zakat can be held for them only from Dec 10, 2026: check the date, or use Dec 10, 2026 or later.');
    const a = text(ar, 'ar', body);
    expect(a).toMatch(/^أُلغيت الوكالة التي كانت سارية/);
    expect(a).not.toMatch(/\{|[٠-٩]/);
  });

  it('names the missing scope in the user language, and the date with no wakalah', () => {
    expect(text(en, 'en', { reason: 'scope_not_covered', scope: 'rent', date: '2026-12-01' }))
      .toBe("This person's wakalah in force on Dec 1, 2026 does not cover Rent and housing. Record a wakalah that covers it, or choose a scope their wakalah covers.");
    expect(text(en, 'en', { reason: 'none_on_date', date: '2026-12-01' })).toMatch(/^This person had no wakalah in force on Dec 1, 2026, so/);
    for (const reason of ['revoked_since', 'scope_not_covered', 'none_on_date']) {
      const k = noWakalahText(new ApiError(422, { error: 'no_wakalah', reason }), 'ar', (x) => x)!.key;
      expect(ar.t(k)).not.toBe(k);
      expect(en.t(k)).not.toBe(k);
    }
  });

  it('ignores other errors', () => {
    expect(noWakalahText(new ApiError(409, { error: 'account_closed' }), 'en', (k) => k)).toBeNull();
    expect(noWakalahText(new Error('x'), 'en', (k) => k)).toBeNull();
  });
});
