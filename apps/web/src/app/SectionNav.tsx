import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation } from 'react-router-dom';
import { useMe } from '../features/auth/me';
import { formatNumber, type Lang } from '../i18n/format';
import { useDismiss } from '../ui/useDismiss';
import { adminTabs, isCurrentTab, moreViews, tabHref, viewTabs, type Section, type Tab } from './nav';
import { useReviewCounts } from './review-counts';
import { useWorkspace } from './workspace';

/**
 * The tab row of an admin or beneficiary page (links with aria-current, not a tablist: each tab is its own route).
 * Admin rows follow CountryAccess.dc.html (above the page); beneficiary views follow Beneficiaries.dc.html (under the page title, BeneficiaryHeader).
 */
export function SectionNav({ section }: { section: Section }) {
  const { t } = useTranslation();
  const me = useMe().data;
  const { pathname, search } = useLocation();
  const admin = section === 'admin';
  const tabs = admin ? adminTabs(me) : viewTabs(me);
  const more = admin ? [] : moreViews(me);
  return (
    <nav className={`section-nav section-nav-${section}`} aria-label={admin ? t('nav.adminLabel') : t('nav.viewsLabel')}>
      {tabs.map((tab) => (
        <Link key={tab.to} to={tabHref(tab.to, pathname, search)} aria-current={isCurrentTab(tab.to, pathname, search) ? 'page' : undefined}>
          {t(tab.labelKey)}
          {tab.to === '/review' && <ReviewBadge />}
        </Link>
      ))}
      {more.length > 0 && <MoreMenu key={pathname} tabs={more} />}
    </nav>
  );
}

/** How many items wait in the workspace (every country the user reviews, under All countries). Nothing while unknown or zero. */
function ReviewBadge() {
  const { t, i18n } = useTranslation();
  const me = useMe().data;
  const ws = useWorkspace().value;
  const ids = (me?.countries ?? []).filter((c) => c.permissions.includes('beneficiaries') || c.permissions.includes('zakat_review')).map((c) => c.countryId);
  const total = useReviewCounts(ws === 'all' ? ids : ids.filter((id) => id === ws)).data?.total;
  if (!total) return null;
  const n = formatNumber(total, (i18n.language === 'ar' ? 'ar' : 'en') as Lang);
  return <span className="section-nav-count"><span aria-hidden="true">{n}</span><span className="visually-hidden">{t('nav.reviewWaiting', { n })}</span></span>;
}

/** "More": a button that opens a short list of links. Escape and a click elsewhere close it. */
function MoreMenu({ tabs }: { tabs: Tab[] }) {
  const { t } = useTranslation();
  const { pathname, search } = useLocation();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  useDismiss(open, () => setOpen(false), box, button);
  const current = tabs.some((tab) => isCurrentTab(tab.to, pathname, search));
  return (
    <div className="section-nav-more" ref={box}>
      <button ref={button} type="button" aria-expanded={open} data-current={current || undefined} onClick={() => setOpen(!open)}>
        {t('nav.more')}
        <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path d="M6 9l6 6 6-6" /></svg>
      </button>
      {open && (
        <ul>
          {tabs.map((tab) => (
            <li key={tab.to}><Link to={tab.to} aria-current={isCurrentTab(tab.to, pathname, search) ? 'page' : undefined}>{t(tab.labelKey)}</Link></li>
          ))}
        </ul>
      )}
    </div>
  );
}
