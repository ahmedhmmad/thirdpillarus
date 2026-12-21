import type { DashboardFigures } from '@bms/shared';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { formatNumber, type Lang } from '../../i18n/format';
import { attentionRows } from './dashboard-model';
import { ScopeLabel } from './ScopeLabel';

/** Needs your attention (the navy card): one line per kind of waiting item, only those above zero. The headline is their sum. */
export function Attention({ attention, lang, sameHome = 0 }: { attention: DashboardFigures['current']['attention']; lang: Lang; sameHome?: number }) {
  const { t } = useTranslation();
  const base = attentionRows(attention);
  // Possible same home (5b) is read live, so it is added here and counted in the heading.
  const rows: Array<{ key: string; count: number; to: string }> = sameHome > 0 ? [...base.rows, { key: 'possibleSameHome', count: sameHome, to: '/home-matches' }] : base.rows;
  const total = base.total + (sameHome > 0 ? sameHome : 0);
  return (
    <section aria-label={t('dashboard.attention.title')} className="dash-attention">
      <span className="dash-attention-eyebrow">{t('dashboard.attention.title')}</span>
      <h2>{total === 1 ? t('dashboard.attentionHeadingOne') : t('dashboard.attentionHeading', { n: formatNumber(total, lang) })}</h2>
      <div className="dash-attn-list">
        {rows.map((r) => (
          <Link key={r.key} to={r.to} className="dash-attn-row">
            <span>{t(`dashboard.attention.${r.key}`)}</span>
            <strong>{formatNumber(r.count, lang)}</strong>
          </Link>
        ))}
      </div>
      <Link to="/review" className="dash-attention-cta">{t('dashboard.openQueue')}</Link>
      <ScopeLabel scope="current" period="" />
    </section>
  );
}
