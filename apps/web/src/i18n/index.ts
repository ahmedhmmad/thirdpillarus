import { createInstance } from 'i18next';
import ICU from 'i18next-icu';
import ar from '@bms/shared/src/i18n/ar.json';
import en from '@bms/shared/src/i18n/en.json';
import type { Lang } from './format';

export const LANG_KEY = 'bms.lang';

export function detectLang(): Lang {
  const saved = typeof localStorage !== 'undefined' ? localStorage.getItem(LANG_KEY) : null;
  if (saved === 'ar' || saved === 'en') return saved;
  return typeof navigator !== 'undefined' && navigator.language.toLowerCase().startsWith('ar') ? 'ar' : 'en';
}

export const dirFor = (lang: Lang): 'rtl' | 'ltr' => (lang === 'ar' ? 'rtl' : 'ltr');

export function createI18n(lang: Lang = detectLang()) {
  const i18n = createInstance();
  void i18n.use(ICU).init({
    lng: lang,
    fallbackLng: 'en',
    resources: { ar: { translation: ar }, en: { translation: en } },
    interpolation: { escapeValue: false },
    initImmediate: false,
  });
  return i18n;
}

export function applyDocumentLang(lang: Lang, doc: Document = document) {
  doc.documentElement.lang = lang;
  doc.documentElement.dir = dirFor(lang);
}
