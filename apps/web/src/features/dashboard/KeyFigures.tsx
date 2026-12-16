import type { DashboardFigures } from '@bms/shared';
import { useTranslation } from 'react-i18next';
import { formatNumber, type Lang } from '../../i18n/format';
import { Ltr } from '../../ui/Ltr';
import { grossReversed, usdText } from './dashboard-model';
import { ScopeLabel } from './ScopeLabel';

/** The four key figures (Main.dc.html, call 8). Each card shows the scope of what it counts. */
export function KeyFigures({ figures, lang, periodText, countriesText }: { figures: DashboardFigures; lang: Lang; periodText: string; countriesText: string }) {
  const { t } = useTranslation();
  const n = (v: number) => formatNumber(v, lang);
  const { current, period } = figures;
  const a = period.assistance;
  const gr = grossReversed(a, lang);
  return (
    <section aria-label={t('dashboard.kpi.title')} className="dash-kpis">
      <div className="card dash-kpi">
        <span className="dash-kpi-label">{t('dashboard.kpi.adults')}</span>
        <span className="dash-kpi-value">{n(current.activeAdults)}</span>
        <span className="dash-kpi-sub">{t('dashboard.kpi.adultsNew', { n: n(period.registrations.newAdults) })}</span>
        {current.ageUnknown > 0 && <span className="dash-kpi-sub">{t('dashboard.kpi.ageUnknown', { n: n(current.ageUnknown) })}</span>}
        <ScopeLabel scope="current" period={periodText} />
      </div>
      <div className="card dash-kpi">
        <span className="dash-kpi-label">{t('dashboard.kpi.dependents')}</span>
        <span className="dash-kpi-value">{n(current.dependents)}</span>
        <span className="dash-kpi-sub">{t('dashboard.kpi.familiesSub', { n: n(current.activeFamilies) })}</span>
        <ScopeLabel scope="current" period={periodText} />
      </div>
      <div className="card dash-kpi">
        <span className="dash-kpi-label">{t('dashboard.kpi.given')}</span>
        <span className="dash-kpi-value"><Ltr>{usdText(a.netUsdMinor, lang)}</Ltr></span>
        <span className="dash-kpi-sub">{t('dashboard.kpi.givenSub', { period: periodText, countries: countriesText })}</span>
        {gr && <span className="dash-kpi-sub">{t('dashboard.kpi.grossReversed', { gross: gr.gross, reversed: gr.reversed })}</span>}
        {a.pendingRateEvents > 0 && <span className="dash-kpi-note">{t('dashboard.pendingRate', { n: n(a.pendingRateEvents) })}</span>}
        <ScopeLabel scope="selected_period" period={periodText} />
      </div>
      <div className="card dash-kpi">
        <span className="dash-kpi-label">{t('dashboard.kpi.events')}</span>
        <span className="dash-kpi-value">{n(a.events)}</span>
        <span className="dash-kpi-sub">{t('dashboard.kpi.eventsSub', { n: n(a.staff) })}</span>
        <ScopeLabel scope="selected_period" period={periodText} />
      </div>
    </section>
  );
}
