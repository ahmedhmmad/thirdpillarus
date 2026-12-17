import { describe, expect, it } from 'vitest';
import ar from '../../../../../packages/shared/src/i18n/ar.json';
import en from '../../../../../packages/shared/src/i18n/en.json';
import { FIELD_ERRORS } from './field.errors';

const get = (cat: unknown, code: string): string | undefined => ((cat as { errors?: Record<string, string> }).errors ?? {})[code];

describe('field error codes', () => {
  const codes = Object.keys(FIELD_ERRORS);
  it('lists the codes', () => expect(codes.length).toBeGreaterThan(10));
  for (const code of codes) {
    it(`${code} has en and ar text with every param`, () => {
      for (const [lang, cat] of [['en', en], ['ar', ar]] as const) {
        const text = get(cat, code);
        expect(text, `${lang} errors.${code}`).toBeTruthy();
        for (const p of FIELD_ERRORS[code as keyof typeof FIELD_ERRORS].params) expect(text, `${lang} errors.${code} param ${p}`).toContain(`{${p}}`);
      }
    });
  }
});
