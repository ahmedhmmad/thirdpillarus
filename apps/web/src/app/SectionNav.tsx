import { useTranslation } from 'react-i18next';
import { Link, useLocation } from 'react-router-dom';
import { useMe } from '../features/auth/me';
import { adminTabs, isCurrentTab, tabHref, viewTabs, type Section } from './nav';

/**
 * The tab row above an admin or beneficiary page (links with aria-current, not a tablist: each tab is its own route).
 * Admin rows follow CountryAccess.dc.html; beneficiary views follow Beneficiaries.dc.html.
 */
export function SectionNav({ section }: { section: Section }) {
  const { t } = useTranslation();
  const me = useMe().data;
  const { pathname, search } = useLocation();
  const tabs = section === 'admin' ? adminTabs(me) : viewTabs(me);
  const label = section === 'admin' ? t('nav.adminLabel') : t('nav.viewsLabel');
  return (
    <nav className={`section-nav section-nav-${section}`} aria-label={label}>
      {tabs.map((tab) => {
        const current = isCurrentTab(tab.to, pathname, search);
        return (
          <Link key={tab.to} to={tabHref(tab.to, pathname, search)} aria-current={current ? 'page' : undefined}>
            {t(tab.labelKey)}
          </Link>
        );
      })}
    </nav>
  );
}
