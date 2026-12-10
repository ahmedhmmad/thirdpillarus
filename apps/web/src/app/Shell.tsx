import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { NavLink, Outlet } from 'react-router-dom';
import { dirFor, LANG_KEY } from '../i18n';
import type { Lang } from '../i18n/format';

export function Chevron() {
  return (
    <svg className="chevron" width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
      <path d="M4 1l5 5-5 5" fill="none" stroke="currentColor" strokeWidth="2" />
    </svg>
  );
}

export function Shell() {
  const { t, i18n } = useTranslation();
  const lang = (i18n.language === 'ar' ? 'ar' : 'en') as Lang;
  const [, force] = useState(0);

  // The shell owns <html dir lang>, derived from the user's locale.
  useEffect(() => {
    document.documentElement.lang = lang;
    document.documentElement.dir = dirFor(lang);
  }, [lang]);

  const toggle = async () => {
    const next: Lang = lang === 'ar' ? 'en' : 'ar';
    localStorage.setItem(LANG_KEY, next);
    await i18n.changeLanguage(next);
    force((n) => n + 1);
  };

  return (
    <div className="shell">
      <header className="topbar">
        <strong className="brand">{t('app.name')}</strong>
        <nav>
          <NavLink to="/">{t('nav.home')}</NavLink>
          <NavLink to="/beneficiaries">
            {t('nav.beneficiaries')} <Chevron />
          </NavLink>
        </nav>
        <button type="button" onClick={() => void toggle()} data-testid="lang-toggle">
          {t('lang.switch')}
        </button>
      </header>
      <main>
        <Outlet />
      </main>
    </div>
  );
}
