import { useEffect, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { loadLanguage } from '.';
import type { Lang } from './format';

/**
 * Renders its children once every listed language's strings are in the i18n instance. The app loads only the active
 * language up front; bilingual screens (cards, wakalah wording, Arabic print sheets) need the others too.
 */
export function WithLanguages({ langs, children }: { langs: Lang[]; children: ReactNode }) {
  const { t, i18n } = useTranslation();
  const missing = langs.filter((l) => !i18n.hasResourceBundle(l, 'translation'));
  const [, setLoaded] = useState(0);
  const key = missing.join(',');
  useEffect(() => {
    if (!key) return;
    let live = true;
    void Promise.all(missing.map(async (l) => i18n.addResourceBundle(l, 'translation', await loadLanguage(l))))
      .then(() => { if (live) setLoaded((n) => n + 1); });
    return () => { live = false; };
  }, [key]); // `missing` is derived from `key`
  return missing.length ? <p>{t('common.loading')}</p> : <>{children}</>;
}
