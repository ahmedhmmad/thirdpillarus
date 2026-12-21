import type { DashboardFigures } from '@bms/shared';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { formatNumber, type Lang } from '../../i18n/format';
import { attentionRows } from './dashboard-model';
import { ScopeLabel } from './ScopeLabel';

/** Needs your attention (the navy card): one line per kind of waiting item, only those above zero. The headline is their sum. */
/** `canOpenHomeMatches`: the same-home row links to /home-matches only for users who may open it (`beneficiaries`); otherwise it is plain text. */
export function Attention({ attention, lang, sameHome = 0, canOpenHomeMatches = false }: { attention: DashboardFigures['current']['attention']; lang: Lang; sameHome?: number; canOpenHomeMatches?: boolean }) {
  const { t } = useTranslation();
  const base = attentionRows(attention);
  // Possible same home (5b) is read live, so it is added here and counted in the heading.
  const rows: Array<{ key: string; count: number; to: string | null }> = sameHome > 0 ? [...base.rows, { key: 'possibleSameHome', count: sameHome, to: canOpenHomeMatches ? '/home-matches' : null }] : base.rows;
  const total = base.total + (sameHome > 0 ? sameHome : 0);
  return (
    <section aria-label={t('dashboard.attention.title')} className="dash-attention">
      <span className="dash-attention-eyebrow">{t('dashboard.attention.title')}</span>
      <h2>{total === 1 ? t('dashboard.attentionHeadingOne') : t('dashboard.attentionHeading', { n: formatNumber(total, lang) })}</h2>
      <div className="dash-attn-list">
        {rows.map((r) => {
          const inner = <><span>{t(`dashboard.attention.${r.key}`)}</span><strong>{formatNumber(r.count, lang)}</strong></>;
          return r.to ? <Link key={r.key} to={r.to} className="dash-attn-row">{inner}</Link> : <div key={r.key} className="dash-attn-row">{inner}</div>;
        })}
      </div>
      <Link to="/review" className="dash-attention-cta">{t('dashboard.openQueue')}</Link>
      <ScopeLabel scope="current" period="" />
    </section>
  );
}
