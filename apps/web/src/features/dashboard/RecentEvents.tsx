import { Money, type Recent } from '@bms/shared';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { formatDay, formatMoney, formatNumber, type Lang } from '../../i18n/format';
import { Badge } from '../../ui/Badge';
import { Ltr } from '../../ui/Ltr';
import { TableWrap } from '../../ui/TableWrap';
import { isLate } from './dashboard-model';

const amountText = (a: { amount: string; currency: string }, lang: Lang): string => {
  try {
    return formatMoney(Money.parse(a.amount, a.currency as Parameters<typeof Money.parse>[1]), lang);
  } catch {
    return `${a.amount} ${a.currency}`;
  }
};

/** The last assistance events (names, so only with `records`). */
export function RecentEvents({ events, lang }: { events: NonNullable<Recent['events']>; lang: Lang }) {
  const { t } = useTranslation();
  const cols = ['date', 'beneficiary', 'program', 'country', 'amount', 'by'] as const;
  return (
    <section aria-label={t('dashboard.recentEvents')} className="card dash-block dash-recent">
      <div className="dash-block-head dash-block-head-row">
        <h2>{t('dashboard.recentEvents')}</h2>
        <Link to="/beneficiaries" className="dash-link">{t('dashboard.viewAll')}</Link>
      </div>
      {events.length === 0 ? <p className="dash-empty">{t('dashboard.noRecent')}</p> : (
        <TableWrap label={t('dashboard.tableOf', { name: t('dashboard.recentEvents') })}>
          <table className="table dash-table">
            <thead><tr>{cols.map((c) => <th key={c} scope="col">{t(`dashboard.table.${c}`)}</th>)}</tr></thead>
            <tbody>
              {events.map((e, i) => (
                <tr key={`${e.date}-${i}`}>
                  <td className="dash-nowrap">{formatDay(e.date, lang)}</td>
                  <td dir="auto">{e.name}</td>
                  <td dir="auto">{e.program}</td>
                  <td>{e.countryCode}</td>
                  <td className="dash-strong"><Ltr>{amountText(e.amount, lang)}</Ltr></td>
                  <td dir="auto" className="dash-muted">{e.by}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      )}
    </section>
  );
}

/** The oldest open applications (names, so only with `approve_applications`). Late after 7 days. */
export function PendingApplications({ rows, total, lang }: { rows: NonNullable<Recent['pendingApplications']>; total: number; lang: Lang }) {
  const { t } = useTranslation();
  return (
    <section aria-label={t('dashboard.pendingApplications')} className="card dash-block dash-pending">
      <div className="dash-block-head dash-block-head-row">
        <h2>{t('dashboard.pendingApplications')} · {formatNumber(total, lang)}</h2>
        <Link to="/review" className="dash-link">{t('dashboard.viewAll')}</Link>
      </div>
      <span className="dash-apps-sub">{t('dashboard.pendingNote')}</span>
      {rows.length === 0 && <p className="dash-empty">{t('dashboard.noPending')}</p>}
      {rows.map((r) => {
        const source = ['staff', 'import', 'invitation', 'public_link'].includes(r.source) ? t(`dashboard.sources.${r.source}`) : r.source;
        return (
          <div key={r.reviewItemId} className="dash-pending-row">
            <span className="dash-pending-who">
              <span className="dash-pending-name" dir="auto">{r.name}</span>
              <span className="dash-pending-meta" dir="auto">{[source, t('dashboard.peopleCount', { n: formatNumber(r.people, lang) }), r.assignedTo].filter(Boolean).join(' · ')}</span>
            </span>
            <span className="dash-pending-end">
              {isLate(r.waitingDays) && <Badge tone="danger" compact>{t('dashboard.late')}</Badge>}
              <span className="dash-pending-age">{r.waitingDays === 1 ? t('dashboard.waitingOne') : t('dashboard.waiting', { n: formatNumber(r.waitingDays, lang) })}</span>
              <Link to="/review" className="dash-pending-review">{t('dashboard.review')}</Link>
            </span>
          </div>
        );
      })}
    </section>
  );
}
