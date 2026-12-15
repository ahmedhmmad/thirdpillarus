import { averageDays, type DashboardFigures, type Period } from '@bms/shared';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { formatNumber, type Lang } from '../../i18n/format';
import { averageText, percentText, STANDARD_PERIODS, type DraftPeriod } from './dashboard-model';
import { ScopeLabel } from './ScopeLabel';

/** The period pills: the same state as the header select. With a custom range none is pressed. */
export function PeriodPills({ period, onPick }: { period: DraftPeriod; onPick: (p: Period) => void }) {
  const { t } = useTranslation();
  return (
    <div role="group" aria-label={t('dashboard.pillsLabel')} className="segmented">
      {STANDARD_PERIODS.map((k) => (
        <button key={k} type="button" className="pill" aria-pressed={period.kind === k} onClick={() => onPick({ kind: k })}>{t(`dashboard.pills.${k}`)}</button>
      ))}
    </div>
  );
}

/** Applications (Main.dc.html): five outcome cards and the average time from application to decision. */
export function Applications({ figures, lang, period, periodText, countriesText, onPick }: {
  figures: DashboardFigures; lang: Lang; period: DraftPeriod; periodText: string; countriesText: string; onPick: (p: Period) => void;
}) {
  const { t } = useTranslation();
  const a = figures.period.applications;
  const n = (v: number) => formatNumber(v, lang);
  const pct = (v: number) => {
    const p = percentText(v, a, lang);
    return p === '—' ? p : t('dashboard.ofDecisions', { pct: p });
  };
  const outcomes = [
    { key: 'received', cls: 'is-received', label: t('dashboard.received'), value: a.received, sub: t('dashboard.receivedSub'), to: '/review' },
    { key: 'approved', cls: 'is-approved', label: t('dashboard.approved'), value: a.approved, sub: pct(a.approved), to: '/review?view=done' },
    { key: 'waiting', cls: 'is-waiting', label: t('dashboard.waitingList'), value: a.waitingList, sub: pct(a.waitingList), to: '/review?view=done' },
    { key: 'denied', cls: 'is-denied', label: t('dashboard.denied'), value: a.denied, sub: pct(a.denied), to: '/review?view=done' },
    { key: 'pending', cls: 'is-pending', label: t('dashboard.pendingReview'), value: figures.current.applicationsPending, sub: t('dashboard.pendingSub'), to: '/review', now: true },
  ];
  const times = [
    { key: 'approved', label: t('dashboard.approved'), s: a.secondsApproved, c: a.approved, note: t('dashboard.avgApproved'), cls: 'is-navy' },
    { key: 'waiting', label: t('dashboard.waitingList'), s: a.secondsWaitingList, c: a.waitingList, note: t('dashboard.avgWaiting'), cls: 'is-brass' },
    { key: 'denied', label: t('dashboard.denied'), s: a.secondsDenied, c: a.denied, note: t('dashboard.avgDenied'), cls: 'is-red' },
  ].map((x) => ({ ...x, days: averageDays(x.s, x.c), avg: averageText(x.s, x.c, lang) }));
  const max = Math.max(...times.map((x) => x.days ?? 0), 0.1);
  return (
    <section aria-label={t('dashboard.applications')} className="card dash-apps">
      <div className="dash-apps-head">
        <div className="dash-apps-title">
          <h2>{t('dashboard.applications')}</h2>
          <span className="dash-apps-sub">{periodText} · {countriesText}</span>
          <ScopeLabel scope="selected_period" period={periodText} />
        </div>
        <PeriodPills period={period} onPick={onPick} />
      </div>
      <div className="dash-outcomes">
        {outcomes.map((o) => (
          <Link key={o.key} to={o.to} className={`dash-outcome ${o.cls}`}>
            <span className="dash-outcome-label">{o.label}</span>
            <span className="dash-outcome-n">{n(o.value)}</span>
            <span className="dash-outcome-sub">{o.sub}</span>
            {o.now && <ScopeLabel scope="current" period={periodText} />}
          </Link>
        ))}
      </div>
      <div className="dash-times">
        <h3 className="dash-times-title">{t('dashboard.applicationsAvg')}</h3>
        <div className="dash-times-grid">
          {times.map((x) => (
            <div key={x.key} className="dash-time">
              <span className="dash-time-top">
                <span className="dash-time-label">{x.label}</span>
                <span className="dash-time-days">{x.avg === null ? t('dashboard.noAverage') : t('dashboard.days', { n: x.avg })}</span>
              </span>
              <div className={`progress dash-bar ${x.cls}`} role="presentation" style={{ '--pct': `${x.days === null ? 0 : Math.round((x.days / max) * 100)}%` } as React.CSSProperties}><span /></div>
              <span className="dash-time-note">{x.note}</span>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
