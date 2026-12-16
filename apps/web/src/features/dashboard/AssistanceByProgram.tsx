import type { CSSProperties } from 'react';
import type { DashboardFigures, DashboardResponse } from '@bms/shared';
import { useTranslation } from 'react-i18next';
import { formatNumber, type Lang } from '../../i18n/format';
import { Ltr } from '../../ui/Ltr';
import { localTotals, programBars, usdText } from './dashboard-model';
import { ScopeLabel } from './ScopeLabel';

/** Assistance by program (USD equivalent), largest first, and a line per country with its local totals. */
export function AssistanceByProgram({ figures, countries, lang, periodText, countriesText }: {
  figures: DashboardFigures; countries: DashboardResponse['countries']; lang: Lang; periodText: string; countriesText: string;
}) {
  const { t } = useTranslation();
  const rows = programBars(figures.period.assistance.byProgram);
  return (
    <div className="dash-pair">
      <section aria-label={t('dashboard.assistanceByProgram')} className="card dash-block">
        <div className="dash-block-head">
          <h2>{t('dashboard.assistanceByProgram')}</h2>
          <span className="dash-apps-sub">{t('dashboard.usdEquivalent')} · {countriesText}</span>
          <ScopeLabel scope="selected_period" period={periodText} />
        </div>
        {rows.length === 0 && <p className="dash-empty">{t('dashboard.noPrograms')}</p>}
        {rows.map((p) => (
          <div key={p.programId} className="dash-program">
            <div className="dash-program-top">
              <span className="dash-program-name">{lang === 'ar' ? p.nameAr || p.nameEn : p.nameEn || p.nameAr}</span>
              <span className="dash-program-amount"><Ltr>{usdText(p.netUsdMinor, lang)}</Ltr> · {t('dashboard.eventsCount', { n: formatNumber(p.events, lang) })}</span>
            </div>
            <div className="progress" role="presentation" style={{ '--pct': `${p.pct}%` } as CSSProperties}><span /></div>
          </div>
        ))}
      </section>
      <section aria-label={t('dashboard.byCountry')} className="card dash-block">
        <div className="dash-block-head">
          <h2>{t('dashboard.byCountry')}</h2>
          <ScopeLabel scope="selected_period" period={periodText} />
        </div>
        {countries.map((c) => {
          const a = c.figures.period.assistance;
          const local = localTotals(a.byCurrency, lang);
          return (
            <div key={c.countryId} className="dash-country-line">
              <span className="dash-country-line-name">{c.name}</span>
              <span className="dash-country-line-sub">{t('dashboard.eventsCount', { n: formatNumber(a.events, lang) })}</span>
              <span className="dash-country-line-amount"><Ltr>{local ? `${local} (${usdText(a.netUsdMinor, lang)})` : usdText(a.netUsdMinor, lang)}</Ltr></span>
            </div>
          );
        })}
      </section>
    </div>
  );
}
