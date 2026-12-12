import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { useQueryClient } from '@tanstack/react-query';
import { NavLink, Outlet, useNavigate } from 'react-router-dom';
import { api } from '../api/client';
import { useCountries } from '../api/hooks';
import { hasPermission, useMe } from '../features/auth/me';
import { NotificationBell } from './NotificationBell';
import { applyDocumentLang, LANG_KEY } from '../i18n';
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

  const me = useMe().data;
  useCountries(); // session-level reference data: loaded once here, shared by every screen
  const qc = useQueryClient();
  const navigate = useNavigate();

  // Signed in: the user's stored locale wins over the localStorage/browser fallback.
  useEffect(() => {
    if (me && me.locale !== i18n.language) void i18n.changeLanguage(me.locale);
    // Only when the profile loads; the toggle below may override for the session.
  }, [me?.id, me?.locale]);

  // The shell owns <html dir lang>, derived from the user's locale.
  useEffect(() => {
    applyDocumentLang(lang);
  }, [lang]);

  const toggle = async () => {
    const next: Lang = lang === 'ar' ? 'en' : 'ar';
    if (!me) localStorage.setItem(LANG_KEY, next); // signed in: the stored locale rules; the toggle is per session
    await i18n.changeLanguage(next);
  };

  return (
    <div className="shell">
      <header className="topbar">
        <strong className="brand">{t('app.name')}</strong>
        <nav>
          <NavLink to="/">{t('nav.home')}</NavLink>
          {hasPermission(me, 'beneficiaries') && (
            <NavLink to="/beneficiaries">
              {t('nav.beneficiaries')} <Chevron />
            </NavLink>
          )}
          {(hasPermission(me, 'beneficiaries') || hasPermission(me, 'zakat_review')) && <NavLink to="/review">{t('nav.review')}</NavLink>}
          {me?.countries.some((c) => c.permissions.includes('beneficiaries') && c.permissions.includes('approve_applications')) && <NavLink to="/import">{t('nav.import')}</NavLink>}
          {hasPermission(me, 'intake') && <NavLink to="/intake">{t('nav.intake')}</NavLink>}
          {hasPermission(me, 'zakat_settings') && <NavLink to="/zakat-settings">{t('nav.zakatSettings')}</NavLink>}
          {hasPermission(me, 'users') && <NavLink to="/users">{t('nav.users')}</NavLink>}
          <NavLink to="/countries">{t('nav.countries')}</NavLink>
          {hasPermission(me, 'programs') && <NavLink to="/programs">{t('nav.programs')}</NavLink>}
          {hasPermission(me, 'rates') && <NavLink to="/rates">{t('nav.rates')}</NavLink>}
          {hasPermission(me, 'audit') && <NavLink to="/audit">{t('nav.audit')}</NavLink>}
        </nav>
        <NotificationBell />
        <button type="button" onClick={() => void toggle()} data-testid="lang-toggle">
          {t('lang.switch')}
        </button>
        <button
          type="button"
          onClick={() => {
            void api('/api/auth/logout', { method: 'POST' }).finally(() => {
              qc.clear();
              navigate('/login', { replace: true });
            });
          }}
        >
          {t('nav.signOut')}
        </button>
      </header>
      <main>
        <Outlet />
      </main>
    </div>
  );
}
