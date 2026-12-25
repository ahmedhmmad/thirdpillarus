import { useInfiniteQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router-dom';
import { api } from '../../api/client';
import { useCountries, type Page } from '../../api/hooks';
import { formatDate, type Lang } from '../../i18n/format';
import { Badge, type Tone } from '../../ui/Badge';
import { Notice } from '../../ui/Field';
import { DateText, Ltr } from '../../ui/Ltr';
import { PageHeader } from '../../ui/PageHeader';
import { TableWrap } from '../../ui/TableWrap';
import { hasPermission, useMe } from '../auth/me';
import { Alerts } from './Alerts';
import './audit.css';

interface Entry {
  id: string; at: string; tableName: string | null; rowId: string | null; action: string;
  before: Record<string, unknown> | null; after: Record<string, unknown> | null; changedFields: string[] | null;
  userId: string | null; kind: 'row' | 'business'; reason: string | null; context: Record<string, unknown> | null;
}

const ACTION_TONE: Record<string, Tone> = { INSERT: 'info', UPDATE: 'warn', DELETE: 'danger' };

const TABS = ['log', 'alerts'] as const;

/** The audit log and, for a System Admin, the misuse alerts: `?tab=alerts`, and `&alert=<id>` for one of them. */
export function Audit() {
  const { t } = useTranslation();
  const me = useMe().data;
  const [params, setParams] = useSearchParams();
  const canAlerts = hasPermission(me, 'users');
  const tab = canAlerts && params.get('tab') === 'alerts' ? 'alerts' : 'log';
  return (
    <section className="page">
      <PageHeader eyebrow={t('nav.admin')} title={t('audit.title')} />
      {canAlerts && (
        <div role="tablist" aria-label={t('audit.title')}>
          {TABS.map((k) => (
            <button key={k} type="button" role="tab" id={`au-tab-${k}`} aria-selected={tab === k} aria-controls="au-panel" onClick={() => setParams(k === 'log' ? {} : { tab: k })}>{t(`audit.tabs.${k}`)}</button>
          ))}
        </div>
      )}
      <div id="au-panel" className="au-panel" {...(canAlerts ? { role: 'tabpanel', 'aria-labelledby': `au-tab-${tab}` } : {})}>
        {tab === 'alerts'
          ? <Alerts alertId={params.get('alert')} open={(id) => setParams(id ? { tab: 'alerts', alert: id } : { tab: 'alerts' })} />
          : <Log />}
      </div>
    </section>
  );
}

function Log() {
  const { t, i18n } = useTranslation();
  const lang = (i18n.language === 'ar' ? 'ar' : 'en') as Lang;
  const viewerTz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const q = useInfiniteQuery({
    queryKey: ['audit'],
    initialPageParam: '',
    queryFn: ({ pageParam }) => api<Page<Entry>>(`/api/audit?limit=50${pageParam ? `&cursor=${encodeURIComponent(pageParam)}` : ''}`),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  const countries = useCountries().data?.items ?? [];
  // The row's country (the country itself, a country_id column, or the business context) sets its time zone; UTC otherwise.
  const zoneOf = (r: Entry): string => {
    const id = r.tableName === 'countries' ? r.rowId : ((r.after?.country_id ?? r.before?.country_id ?? r.context?.countryId) as string | undefined);
    return countries.find((c) => c.id === id)?.timeZone ?? 'UTC';
  };
  const rows = q.data?.pages.flatMap((p) => p.items) ?? [];
  return (
    <>
      {q.isPending ? <p>{t('common.loading')}</p> : q.isError ? <Notice kind="error">{t('common.error')}</Notice> : rows.length === 0 ? <p>{t('common.none')}</p> : (
        <div className="card au-list">
          <TableWrap>
            <table className="table au-table">
              <thead><tr><th>{t('audit.when')}</th><th>{t('audit.who')}</th><th>{t('audit.kind')}</th><th>{t('audit.what')}</th><th>{t('audit.reason')}</th><th>{t('audit.details')}</th></tr></thead>
              <tbody>
                {rows.map((r) => {
                  const ctx = r.context ? JSON.stringify(r.context) : '';
                  return (
                    <tr key={r.id}>
                      <td className="au-when"><DateText>{formatDate(new Date(r.at), zoneOf(r), viewerTz, lang)}</DateText></td>
                      <td>{r.userId ? <Ltr>{r.userId.slice(0, 8)}</Ltr> : t('audit.system')}</td>
                      <td>{t(r.kind === 'row' ? 'audit.row' : 'audit.business')}</td>
                      <td>
                        <div className="au-what">
                          {r.tableName && <Ltr>{r.tableName}</Ltr>}
                          <Badge tone={ACTION_TONE[r.action] ?? 'neutral'} compact><Ltr>{r.action}</Ltr></Badge>
                        </div>
                      </td>
                      <td dir="auto">{r.reason ?? ''}</td>
                      <td>
                        {r.changedFields?.length
                          ? <ul className="chips au-fields">{r.changedFields.map((f) => <li key={f} className="chip"><Ltr>{f}</Ltr></li>)}</ul>
                          : ctx && <span className={ctx.includes('***') ? 'au-masked' : 'au-context'}><Ltr>{ctx}</Ltr></span>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </TableWrap>
        </div>
      )}
      {q.hasNextPage && <button type="button" className="neutral au-more" disabled={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>{t('common.loadMore')}</button>}
    </>
  );
}
