import { describe, expect, it } from 'vitest';
import ar from '../../../../../packages/shared/src/i18n/ar.json';
import en from '../../../../../packages/shared/src/i18n/en.json';
import { MESSAGING_ERRORS } from './messaging.errors';

const get = (cat: unknown, code: string): string | undefined => ((cat as { errors?: Record<string, string> }).errors ?? {})[code];

describe('messaging error codes', () => {
  const codes = Object.keys(MESSAGING_ERRORS);
  it('lists the codes', () => expect(codes.length).toBe(16));
  for (const code of codes) {
    it(`${code} has en and ar text with every param`, () => {
      for (const [lang, cat] of [['en', en], ['ar', ar]] as const) {
        const text = get(cat, code);
        expect(text, `${lang} errors.${code}`).toBeTruthy();
        for (const p of MESSAGING_ERRORS[code as keyof typeof MESSAGING_ERRORS].params) expect(text, `${lang} errors.${code} param ${p}`).toContain(`{${p}}`);
      }
    });
  }
});
