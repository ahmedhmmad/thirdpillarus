import type { CSSProperties } from 'react';
import type { InsightsFigures } from '@bms/shared';
import { useTranslation } from 'react-i18next';
import { formatNumber, type Lang } from '../../i18n/format';
import { barPct } from './dashboard-model';
import { ScopeLabel } from './ScopeLabel';

/** By tag (Main.dc.html "People served" tag tile): people per tag as bars. A person can hold several tags, so the bars can add up to more than the people. */
export function ByTag({ rows, lang }: { rows: InsightsFigures['byTag']; lang: Lang }) {
  const { t } = useTranslation();
  const max = Math.max(0, ...rows.map((r) => r.people));
  return (
    <section aria-label={t('dashboard.byTag.title')} className="card dash-block" data-testid="by-tag">
      <div className="dash-block-head">
        <h2>{t('dashboard.byTag.title')}</h2>
        <span className="dash-apps-sub">{t('dashboard.byTag.note')}</span>
        <ScopeLabel scope="current" period="" />
      </div>
      {rows.length === 0 ? <p className="dash-apps-sub">{t('dashboard.byTag.none')}</p> : (
        <div className="dash-tile">
          {rows.map((r) => (
            <div key={r.key} className="dash-share">
              <span className="dash-share-top">
                <span className="dash-share-label">{r.name}</span>
                <span className="dash-share-n"><strong>{formatNumber(r.people, lang)}</strong></span>
              </span>
              <div className="progress" role="presentation" style={{ '--pct': `${barPct(r.people, max)}%` } as CSSProperties}><span /></div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

/** Outside aid reported (Main.dc.html): the families who report aid from other charities that is running now. Not counted in Third Pillar's totals. */
export function OutsideAid({ aid, lang }: { aid: InsightsFigures['outsideAid']; lang: Lang }) {
  const { t } = useTranslation();
  return (
    <section aria-label={t('dashboard.outsideAid.title')} className="card dash-block" data-testid="outside-aid">
      <div className="dash-block-head">
        <h2>{t('dashboard.outsideAid.title')}</h2>
        <span className="dash-apps-sub">{t('dashboard.outsideAid.note')}</span>
        <ScopeLabel scope="current" period="" />
      </div>
      <div className="dash-numbers">
        <div className="dash-number">
          <span className="dash-number-value">{formatNumber(aid.households, lang)}</span>
          <span className="dash-number-label">{t('dashboard.outsideAid.households')}</span>
        </div>
        <div className="dash-number">
          <span className="dash-number-value">{formatNumber(aid.entries, lang)}</span>
          <span className="dash-number-label">{t('dashboard.outsideAid.entries')}</span>
        </div>
      </div>
    </section>
  );
}
