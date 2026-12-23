import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { useQueryClient } from '@tanstack/react-query';
import { Link, NavLink, Outlet, useLocation, useMatches, useNavigate } from 'react-router-dom';
import { api } from '../api/client';
import { apiErrorText } from '../api/error-text';
import { clearLocked, useLockedRefusal } from '../api/locked';
import { clearAccessToken } from '../features/auth/cognitoToken';
import { getSignInAdapter } from '../features/auth/signin';
import { nameFor, useCountries } from '../api/hooks';
import { hasPermission, useMe, type Me } from '../features/auth/me';
import { IconDashboard, IconHeart, IconIntake, IconLedger, IconLock, IconMessage, IconPeople, IconPrograms, IconQr, IconReview } from '../ui/icons';
import { NotificationBell } from './NotificationBell';
import { SectionNav } from './SectionNav';
import { adminHome, adminTabs, beneficiariesHome, distributionsHome, ledgerHome, logAssistanceHome, messagesHome, moneyReviewHome, programsHome, type Section } from './nav';
import { WorkspaceBox, WorkspaceProvider } from './workspace';
import { applyDocumentLang, LANG_KEY, switchLanguage } from '../i18n';
import type { Lang } from '../i18n/format';
import { roleName, rolesWithCountry } from '../i18n/role-name';
import './shell.css';

/** The section of the deepest matched route that names one (`handle.section` in routes.tsx). */
function useSection(): Section | undefined {
  const matches = useMatches();
  for (let i = matches.length - 1; i >= 0; i--) {
    const section = (matches[i]!.handle as { section?: Section } | undefined)?.section;
    if (section) return section;
  }
  return undefined;
}

/**
 * "Role · Country" for each of the user's countries. The same roles in every country show once: "Role · all countries"
 * when the user holds every country, otherwise "Role · Egypt, Gaza".
 */
function useRoleLine(me: Me | undefined, lang: Lang): string {
  const { t } = useTranslation();
  const countries = useCountries().data?.items;
  const held = me?.countries ?? [];
  const rolesOf = (c: (typeof held)[number]) => c.roles.map((r) => roleName(t, r)).join(', ');
  const nameOf = (c: (typeof held)[number]) => {
    const row = countries?.find((x) => x.id === c.countryId);
    return row ? nameFor(row, lang) : c.code;
  };
  const first = held[0];
  if (first && held.length > 1 && held.every((c) => rolesOf(c) === rolesOf(first))) {
    const everyCountry = countries !== undefined && countries.every((x) => held.some((c) => c.countryId === x.id));
    return `${rolesOf(first)} · ${everyCountry ? t('shell.roleAllCountries') : held.map(nameOf).join(', ')}`;
  }
  return held.map((c) => rolesWithCountry(t, c.roles, nameOf(c))).join(' / ');
}

/** The shell inside the user's country workspace (keyed by user, so another user in this browser starts afresh). */
export function Shell() {
  const me = useMe().data;
  if (!me) return null; // RequireAuth renders the shell only once /api/me has answered
  return (
    <WorkspaceProvider key={me.id} me={me}>
      <ShellLayout />
    </WorkspaceProvider>
  );
}

function ShellLayout() {
  const { t, i18n } = useTranslation();
  const lang = (i18n.language === 'ar' ? 'ar' : 'en') as Lang;

  const me = useMe().data;
  const countryRows = useCountries().data?.items; // session-level reference data: loaded once here, shared by every screen
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const section = useSection();
  const locked = useLockedRefusal();
  useEffect(() => { clearLocked(); }, [pathname]); // the notice is about the last screen's request
  const roleLine = useRoleLine(me, lang);
  const canUnlock = countryRows?.filter((c) => me?.lockedCountries?.includes(c.id)) ?? [];

  // Signed in: the user's stored locale wins over the localStorage/browser fallback.
  useEffect(() => {
    if (me && me.locale !== i18n.language) void switchLanguage(i18n, me.locale);
    // Only when the profile loads; the toggle below may override for the session.
  }, [me?.id, me?.locale]);

  // The shell owns <html dir lang>, derived from the user's locale.
  useEffect(() => {
    applyDocumentLang(lang);
  }, [lang]);

  const toggle = async () => {
    const next: Lang = lang === 'ar' ? 'en' : 'ar';
    if (!me) localStorage.setItem(LANG_KEY, next); // signed in: the stored locale rules; the toggle is per session
    await switchLanguage(i18n, next);
  };

  const benHome = beneficiariesHome(me);
  const reviewHome = moneyReviewHome(me);
  const logHome = logAssistanceHome(me);
  const walletHome = ledgerHome(me);
  const distHome = distributionsHome(me);
  const msgHome = messagesHome(me);
  const progHome = programsHome(me);
  // "Admin & settings" only for someone with an admin page beyond the Countries list everyone can read (the mockup's Case Worker has none).
  const showAdmin = adminTabs(me).length > 1 || canUnlock.length > 0 || hasPermission(me, 'country_lock');
  // Beneficiaries is current on its whole section, the household page included (it has no tab row of its own).
  const benCurrent = section === 'beneficiaries' || pathname.startsWith('/beneficiaries');
  const userName = (lang === 'ar' && me?.name_ar) || me?.name_en;

  return (
    <div className="app">
      <aside className="sidebar">
        <div className="sidebar-inner">
          <Link to="/" className="sidebar-logo" aria-label={t('shell.logoHome')}>
            <img src="/brand/logo-352.webp" width="176" height="176" alt="Third Pillar – returning the favours bestowed upon us" />
          </Link>
          <div className="workspace-slot">
            <WorkspaceBox />
          </div>
          <nav className="sidebar-nav" aria-label={t('nav.mainLabel')}>
            <NavLink to="/" end>
              <IconDashboard />
              {t('nav.home')}
            </NavLink>
            {benHome && (
              <Link to={benHome} aria-current={benCurrent ? 'page' : undefined}>
                <IconPeople />
                {t('nav.beneficiaries')}
              </Link>
            )}
            {reviewHome && (
              <Link to={reviewHome} aria-current={pathname === '/review' ? 'page' : undefined}>
                <IconReview />
                {t('nav.review')}
              </Link>
            )}
            {hasPermission(me, 'intake') && (
              <NavLink to="/intake">
                <IconIntake />
                {t('nav.intake')}
              </NavLink>
            )}
            {logHome && (
              <NavLink to={logHome}>
                <IconHeart />
                {t('nav.logAssistance')}
              </NavLink>
            )}
            {distHome && (
              <NavLink to={distHome}>
                <IconQr />
                {t('nav.distributionsQr')}
              </NavLink>
            )}
            {msgHome && (
              <NavLink to={msgHome}>
                <IconMessage />
                {t('nav.messages')}
              </NavLink>
            )}
            {walletHome && (
              <NavLink to={walletHome}>
                <IconLedger />
                {t('nav.ledger')}
              </NavLink>
            )}
            {progHome && (
              <NavLink to={progHome}>
                <IconPrograms />
                {t('nav.programs')}
              </NavLink>
            )}
            {showAdmin && <Link to={adminHome(me)} aria-current={section === 'admin' ? 'page' : undefined}>
              <IconLock />
              {t('nav.admin')}
            </Link>}
          </nav>
          <div className="sidebar-user">
            <div className="sidebar-user-id">
              <span className="sidebar-user-name" dir="auto">{userName}</span>
              {roleLine && <span className="sidebar-user-role">{roleLine}</span>}
            </div>
            <div className="sidebar-user-actions">
              <NotificationBell />
              <Link to="/settings" className="sidebar-action">{t('nav.settings')}</Link>
              <button type="button" className="sidebar-action" onClick={() => void toggle()} data-testid="lang-toggle">
                {t('lang.switch')}
              </button>
              <button
                type="button"
                className="sidebar-action sidebar-signout"
                onClick={() => {
                  void api('/api/auth/logout', { method: 'POST' }).finally(() => {
                    clearAccessToken(); // the Cognito access token lives in memory only; drop it with the session
                    qc.clear();
                    // Also end the Hosted UI session; it redirects back to /login. Without one, go there directly.
                    if (!getSignInAdapter().signOut?.()) navigate('/login', { replace: true });
                  });
                }}
              >
                {t('nav.signOut')}
              </button>
            </div>
          </div>
        </div>
      </aside>
      <main className="app-main">
        {section === 'admin' && <SectionNav section="admin" />}
        {locked && (
          <p role="status" className="notice error app-locked">
            {apiErrorText(locked, t)}{' '}
            <button type="button" className="compact" onClick={clearLocked}>{t('exports.close')}</button>
          </p>
        )}
        {canUnlock.length > 0 && (
          <p role="status" className="notice app-locked">
            {t('shell.lockedCanUnlock', { countries: new Intl.ListFormat(lang, { type: 'conjunction' }).format(canUnlock.map((c) => nameFor(c, lang))) })}{' '}
            <Link to="/countries">{t('nav.countries')}</Link>
          </p>
        )}
        <Outlet />
      </main>
    </div>
  );
}
