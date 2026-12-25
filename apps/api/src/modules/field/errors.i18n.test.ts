import { describe, expect, it } from 'vitest';
import ar from '../../../../../packages/shared/src/i18n/ar.json';
import en from '../../../../../packages/shared/src/i18n/en.json';
import { FIELD_ERRORS } from './field.errors';

const get = (cat: unknown, code: string): string | undefined => ((cat as { errors?: Record<string, string> }).errors ?? {})[code];

/** What a registration sent from a phone can be refused with, thrown by the services it passes through. */
const INTAKE_REFUSALS: Record<string, readonly string[]> = {
  wakalah_wording_changed: ['current', 'sent'], form_version_unknown: ['version'], consent_missing: [], invalid_id_number: [], invalid_document_type: [],
  permission_denied: ['missingPermission', 'needsRole'],
};

describe('field error codes', () => {
  const params: Record<string, readonly string[]> = { ...INTAKE_REFUSALS, ...Object.fromEntries(Object.entries(FIELD_ERRORS).map(([code, e]) => [code, e.params])) };
  const codes = Object.keys(params);
  it('lists the codes', () => expect(codes.length).toBeGreaterThan(10));
  for (const code of codes) {
    it(`${code} has en and ar text with every param`, () => {
      for (const [lang, cat] of [['en', en], ['ar', ar]] as const) {
        const text = get(cat, code);
        expect(text, `${lang} errors.${code}`).toBeTruthy();
        for (const p of params[code]!) expect(text, `${lang} errors.${code} param ${p}`).toContain(`{${p}}`);
      }
    });
  }
});
