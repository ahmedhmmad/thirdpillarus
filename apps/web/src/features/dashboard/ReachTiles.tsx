import type { ReachDashboard } from '@bms/shared';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { formatNumber, type Lang } from '../../i18n/format';
import { Ltr } from '../../ui/Ltr';

/** Messaging and public-apply tiles: this month's messages, spend, invitations, and the public applications waiting. Same cards as the key figures. */
export function ReachTiles({ reach, lang }: { reach: ReachDashboard; lang: Lang }) {
  const { t } = useTranslation();
  const n = (v: number) => formatNumber(v, lang);
  const f = reach.combined;
  const usd = new Intl.NumberFormat(lang === 'ar' ? 'ar-EG-u-nu-latn' : 'en-US', { style: 'currency', currency: 'USD' }).format(f.spendUsd);
  return (
    <section aria-label={t('dashboard.reach.title')} className="dash-kpis" data-testid="reach-tiles">
      <div className="card dash-kpi">
        <span className="dash-kpi-label">{t('dashboard.reach.messagesSent')}</span>
        <span className="dash-kpi-value">{n(f.messagesSent)}</span>
        <span className="dash-kpi-sub">{t('dashboard.reach.thisMonth')}</span>
      </div>
      <div className="card dash-kpi">
        <span className="dash-kpi-label">{t('dashboard.reach.messagesFailed')}</span>
        <span className="dash-kpi-value">{n(f.messagesFailed)}</span>
        <Link className="dash-kpi-sub" to="/messages?tab=attention">{t('dashboard.reach.openMessages')}</Link>
      </div>
      <div className="card dash-kpi">
        <span className="dash-kpi-label">{t('dashboard.reach.spend')}</span>
        <span className="dash-kpi-value"><Ltr>{usd}</Ltr></span>
        <span className="dash-kpi-sub">{t('dashboard.reach.thisMonth')}</span>
      </div>
      <div className="card dash-kpi">
        <span className="dash-kpi-label">{t('dashboard.reach.invitationsSent')}</span>
        <span className="dash-kpi-value">{n(f.invitationsSent)}</span>
        <Link className="dash-kpi-sub" to="/invitations">{t('dashboard.reach.openInvitations')}</Link>
      </div>
      <div className="card dash-kpi">
        <span className="dash-kpi-label">{t('dashboard.reach.invitationsSubmitted')}</span>
        <span className="dash-kpi-value">{n(f.invitationsSubmitted)}</span>
        <span className="dash-kpi-sub">{t('dashboard.reach.thisMonth')}</span>
      </div>
      <div className="card dash-kpi">
        <span className="dash-kpi-label">{t('dashboard.reach.publicAwaiting')}</span>
        <span className="dash-kpi-value">{n(f.publicApplicationsAwaiting)}</span>
        <Link className="dash-kpi-sub" to="/review?kind=application">{t('dashboard.reach.openQueue')}</Link>
      </div>
    </section>
  );
}
