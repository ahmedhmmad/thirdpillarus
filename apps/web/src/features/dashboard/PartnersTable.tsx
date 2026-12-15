import type { DashboardFigures } from '@bms/shared';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { formatNumber, type Lang } from '../../i18n/format';
import { Ltr } from '../../ui/Ltr';
import { TableWrap } from '../../ui/TableWrap';
import { usdText } from './dashboard-model';
import { ScopeLabel } from './ScopeLabel';

/** Partners (all time): the rows are already summed over the chosen countries by the server, with the union of programs. A partner with zeros is still listed. */
export function PartnersTable({ partners, lang, canManage }: { partners: DashboardFigures['allTime']['partners']; lang: Lang; canManage: boolean }) {
  const { t } = useTranslation();
  const n = (v: number) => formatNumber(v, lang);
  const cols = ['partner', 'programs', 'distributions', 'families', 'people', 'aid'] as const;
  return (
    <section aria-label={t('dashboard.partners')} className="card dash-block">
      <div className="dash-block-head dash-block-head-row">
        <span className="dash-block-title">
          <h2>{t('dashboard.partners')}</h2>
          <span className="dash-apps-sub">{t('dashboard.partnersNote')}</span>
          <ScopeLabel scope="all_time" period="" />
        </span>
        {canManage && <Link to="/partners" className="dash-link">{t('dashboard.managePartners')}</Link>}
      </div>
      {partners.length === 0 ? <p className="dash-empty">{t('dashboard.noPartners')}</p> : (
        <TableWrap label={t('dashboard.tableOf', { name: t('dashboard.partners') })}>
          <table className="table dash-table">
            <thead><tr>{cols.map((c) => <th key={c} scope="col">{t(`dashboard.partnerCols.${c}`)}</th>)}</tr></thead>
            <tbody>
              {partners.map((p) => (
                <tr key={p.partnerId}>
                  <td><span className="dash-partner-name">{p.name}</span><span className="dash-partner-country">{p.country}</span></td>
                  <td>{n(p.programs)}</td>
                  <td>{n(p.distributions)}</td>
                  <td>{n(p.families)}</td>
                  <td>{n(p.people)}</td>
                  <td className="dash-strong"><Ltr>{usdText(p.usdMinor, lang, false)}</Ltr></td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      )}
    </section>
  );
}
