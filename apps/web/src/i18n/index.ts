import { createInstance, type i18n as I18n } from 'i18next';
import ICU from 'i18next-icu';
import { setApiLanguage } from '../api/client';
import type { Lang } from './format';

export const LANG_KEY = 'bms.lang';

type Strings = Record<string, unknown>;

// Each language's strings are their own chunk: the starting bundle carries
// neither (spec: starting bundle under 200 KB compressed). The app loads the
// active language before first render and the other one on switch.
const loaded: Partial<Record<Lang, Strings>> = {};
const loaders: Record<Lang, () => Promise<{ default: Strings }>> = {
  ar: () => import('@bms/shared/src/i18n/ar.json'),
  en: () => import('@bms/shared/src/i18n/en.json'),
};

/** Make a language's strings available to createI18n without loading them (tests). */
export function registerLanguage(lang: Lang, strings: Strings) {
  loaded[lang] = strings;
}

export async function loadLanguage(lang: Lang): Promise<Strings> {
  return (loaded[lang] ??= (await loaders[lang]()).default);
}

export function detectLang(): Lang {
  const saved = typeof localStorage !== 'undefined' ? localStorage.getItem(LANG_KEY) : null;
  if (saved === 'ar' || saved === 'en') return saved;
  return typeof navigator !== 'undefined' && navigator.language.toLowerCase().startsWith('ar') ? 'ar' : 'en';
}

export const dirFor = (lang: Lang): 'rtl' | 'ltr' => (lang === 'ar' ? 'rtl' : 'ltr');

/** Synchronous: uses whatever languages are already loaded or registered. */
export function createI18n(lang: Lang = detectLang()) {
  const i18n = createInstance();
  const resources = Object.fromEntries(Object.entries(loaded).map(([l, s]) => [l, { translation: s }]));
  void i18n.use(ICU).init({
    lng: lang,
    fallbackLng: 'en',
    resources,
    interpolation: { escapeValue: false },
    initImmediate: false,
  });
  setApiLanguage(lang);
  i18n.on('languageChanged', setApiLanguage); // synchronous, so a request made right after a switch already carries the new language
  return i18n;
}

/** Load the language's strings if needed, then switch to it. */
export async function switchLanguage(i18n: I18n, lang: Lang) {
  if (!i18n.hasResourceBundle(lang, 'translation')) i18n.addResourceBundle(lang, 'translation', await loadLanguage(lang));
  await i18n.changeLanguage(lang);
}

export function applyDocumentLang(lang: Lang, doc: Document = document) {
  doc.documentElement.lang = lang;
  doc.documentElement.dir = dirFor(lang);
}
