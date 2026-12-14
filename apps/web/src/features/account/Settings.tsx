import { lazy, Suspense } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router-dom';
import { PageHeader } from '../../ui/PageHeader';
import { ProfileTab } from './ProfileTab';
import './account.css';

// Two-step sign-in pulls in the QR code library; Security stays out of the Profile tab's bundle.
const SecurityTab = lazy(() => import('./SecurityTab').then((m) => ({ default: m.SecurityTab })));

const TABS = ['profile', 'security'] as const;
type Tab = (typeof TABS)[number];

/** Your own account: Profile and Security tabs, chosen by `?tab=` (profile when absent or unknown). */
export function Settings() {
  const { t } = useTranslation();
  const [params, setParams] = useSearchParams();
  const tab: Tab = params.get('tab') === 'security' ? 'security' : 'profile';
  const go = (k: Tab) => setParams(k === 'profile' ? {} : { tab: k }, { replace: true });
  return (
    <section className="page">
      <PageHeader eyebrow={t('settings.eyebrow')} title={t('settings.title')} />
      <div role="tablist" aria-label={t('settings.tabsLabel')}>
        {TABS.map((k) => (
          <button key={k} type="button" role="tab" id={`st-tab-${k}`} aria-selected={tab === k} aria-controls="st-panel" tabIndex={tab === k ? 0 : -1} onClick={() => go(k)}>
            {t(`settings.tabs.${k}`)}
          </button>
        ))}
      </div>
      <div id="st-panel" role="tabpanel" aria-labelledby={`st-tab-${tab}`} className="st-panel">
        {tab === 'profile' ? <ProfileTab /> : <Suspense fallback={<p>{t('common.loading')}</p>}><SecurityTab /></Suspense>}
      </div>
    </section>
  );
}
