import { AGE_BANDS, type DashboardFigures } from '@bms/shared';
import type { CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import { formatNumber, type Lang } from '../../i18n/format';
import { barPct, sharePct } from './dashboard-model';
import { ScopeLabel } from './ScopeLabel';

type Reach = DashboardFigures['period']['reach'];

/** One band with its count, its share of household members reached and a bar relative to the largest band of the group. */
function Bars({ title, rows, total, lang }: { title: string; rows: Array<{ key: string; label: string; n: number }>; total: number; lang: Lang }) {
  const max = Math.max(0, ...rows.map((r) => r.n));
  return (
    <div className="dash-tile">
      <h3 className="dash-tile-title">{title}</h3>
      {rows.map((r) => (
        <div key={r.key} className="dash-share">
          <span className="dash-share-top">
            <span className="dash-share-label">{r.label}</span>
            <span className="dash-share-n"><strong>{formatNumber(r.n, lang)}</strong> · {sharePct(r.n, total, lang)}</span>
          </span>
          <div className="progress" role="presentation" style={{ '--pct': `${barPct(r.n, max)}%` } as CSSProperties}><span /></div>
        </div>
      ))}
    </div>
  );
}

/** People served (Main.dc.html): three separate numbers, then gender and age. Percentages are of the household members reached. */
export function PeopleServed({ reach, lang, periodText }: { reach: Reach; lang: Lang; periodText: string }) {
  const { t } = useTranslation();
  const n = (v: number) => formatNumber(v, lang);
  const total = reach.householdMembersReached;
  const gender = (['female', 'male', 'unknown'] as const).map((k) => ({ key: k, label: t(`dashboard.${k}`), n: reach.gender[k] }));
  const age = AGE_BANDS.map((k) => ({ key: k, label: t(`dashboard.ageBands.${k}`), n: reach.age[k] }));
  const numbers = [
    { key: 'direct', label: t('dashboard.directBeneficiaries'), value: reach.directBeneficiaries },
    { key: 'households', label: t('dashboard.householdsServed'), value: reach.householdsServed },
    { key: 'members', label: t('dashboard.membersReached'), value: reach.householdMembersReached },
  ];
  return (
    <section aria-label={t('dashboard.peopleServed')} className="card dash-block">
      <div className="dash-block-head">
        <h2>{t('dashboard.peopleServed')}</h2>
        <span className="dash-apps-sub">{t('dashboard.peopleServedNote', { period: periodText })}</span>
        <span className="dash-apps-sub">{t('dashboard.peopleServedReversedNote')}</span>
        <ScopeLabel scope="selected_period" period={periodText} />
      </div>
      <div className="dash-numbers">
        {numbers.map((x) => (
          <div key={x.key} className="dash-number">
            <span className="dash-number-value">{n(x.value)}</span>
            <span className="dash-number-label">{x.label}</span>
          </div>
        ))}
      </div>
      <div className="dash-tiles">
        <Bars title={t('dashboard.gender')} rows={gender} total={total} lang={lang} />
        <Bars title={t('dashboard.age')} rows={age} total={total} lang={lang} />
      </div>
    </section>
  );
}
