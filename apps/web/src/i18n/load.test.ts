import ar from '@bms/shared/src/i18n/ar.json';
import { describe, expect, it } from 'vitest';
import { createI18n, switchLanguage } from '.';

describe('switchLanguage', () => {
  it('adds the language strings when the instance does not have them, then switches', async () => {
    const i18n = createI18n('en');
    i18n.removeResourceBundle('ar', 'translation');
    expect(i18n.hasResourceBundle('ar', 'translation')).toBe(false);
    await switchLanguage(i18n, 'ar');
    expect(i18n.language).toBe('ar');
    expect(i18n.t('common.loading')).toBe((ar as { common: { loading: string } }).common.loading);
  });
});
