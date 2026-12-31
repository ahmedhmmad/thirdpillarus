import { useState, type CSSProperties } from 'react';
import { choiceLabel, type InsightsFigures } from '@bms/shared';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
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

/**
 * Outside aid reported (Main.dc.html lines 146-262): its own range pills (last 12 months / all time), the tiles that need no money
 * (households reporting, their share, organisations, people covered, support running today), households per type of aid, and the
 * link to Needs review. No money totals: amounts are optional and in mixed currencies. Not counted in Third Pillar's totals.
 */
export function OutsideAid({ aid, lang }: { aid: InsightsFigures['outsideAid']; lang: Lang }) {
  const { t } = useTranslation();
  const [range, setRange] = useState<'year' | 'all'>('year');
  const r = aid[range];
  const n = (x: number) => formatNumber(x, lang);
  const share = r.totalHouseholds > 0 ? `${n(Math.round((r.households / r.totalHouseholds) * 100))}%` : '–';
  const tiles: Array<{ key: string; value: string; note: string }> = [
    { key: 'households', value: n(r.households), note: t('dashboard.outsideAid.householdsNote') },
    { key: 'share', value: share, note: t(`dashboard.outsideAid.shareNote.${range}`, { n: n(r.households), total: n(r.totalHouseholds) }) },
    { key: 'organisations', value: n(r.organisations), note: t('dashboard.outsideAid.organisationsNote') },
    { key: 'people', value: n(r.people), note: t('dashboard.outsideAid.peopleNote') },
    { key: 'running', value: n(aid.households), note: t('dashboard.outsideAid.runningNote', { entries: n(aid.entries) }) },
  ];
  const max = Math.max(0, ...r.byType.map((x) => x.households));
  return (
    <section aria-label={t('dashboard.outsideAid.title')} className="card dash-block" data-testid="outside-aid">
      <div className="dash-block-head dash-block-head-row">
        <div className="dash-block-title">
          <h2>{t('dashboard.outsideAid.title')}</h2>
          <span className="dash-apps-sub">{t('dashboard.outsideAid.note')}</span>
        </div>
        <div role="group" aria-label={t('dashboard.outsideAid.rangesLabel')} className="segmented">
          {(['year', 'all'] as const).map((k) => (
            <button key={k} type="button" className="pill" aria-pressed={range === k} onClick={() => setRange(k)}>{t(`dashboard.outsideAid.ranges.${k}`)}</button>
          ))}
        </div>
      </div>
      <div className="dash-numbers">
        {tiles.map((x) => (
          <div key={x.key} className="dash-number">
            <span className="dash-number-label">{t(`dashboard.outsideAid.${x.key}`)}</span>
            <span className="dash-number-value">{x.value}</span>
            <span className="dash-number-note">{x.note}</span>
          </div>
        ))}
      </div>
      <div className="dash-aid-types">
        <span className="dash-share-top dash-muted"><span>{t('dashboard.outsideAid.byType')}</span><span>{t(`dashboard.outsideAid.ranges.${range}`)}</span></span>
        {r.byType.length === 0 ? <p className="dash-empty">{t('dashboard.outsideAid.byTypeNone')}</p> : r.byType.map((x) => (
          <div key={x.type} className="dash-share">
            <span className="dash-share-top">
              <span className="dash-share-label" dir="auto">{choiceLabel('aidType', x.type, lang)}</span>
              <span className="dash-share-n">{t('dashboard.outsideAid.byTypeHouseholds', { n: n(x.households) })}</span>
            </span>
            <div className="progress" role="presentation" style={{ '--pct': `${barPct(x.households, max)}%` } as CSSProperties}><span /></div>
          </div>
        ))}
      </div>
      <Link to="/review" className="dash-link">{t('dashboard.outsideAid.review')}</Link>
    </section>
  );
}
