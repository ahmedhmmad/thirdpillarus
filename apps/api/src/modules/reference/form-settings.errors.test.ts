import { describe, expect, it } from 'vitest';
import ar from '../../../../../packages/shared/src/i18n/ar.json';
import en from '../../../../../packages/shared/src/i18n/en.json';
import { FORM_ERRORS } from './form-settings.errors';

const get = (cat: unknown, code: string): string | undefined => ((cat as { errors?: Record<string, string> }).errors ?? {})[code];

describe('form settings error codes', () => {
  for (const [code, def] of Object.entries(FORM_ERRORS)) {
    it(`${code} has en and ar text with every param`, () => {
      for (const [lang, cat] of [['en', en], ['ar', ar]] as const) {
        const text = get(cat, code);
        expect(text, `${lang} errors.${code}`).toBeTruthy();
        for (const p of def.params) expect(text, `${lang} errors.${code} param ${p}`).toContain(`{${p}}`);
      }
    });
  }
});
