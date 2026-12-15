import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { Money } from '@bms/shared';
import { api } from '../../api/client';
import { nameFor, type Page } from '../../api/hooks';
import { formatDay, type Lang } from '../../i18n/format';
import { Badge } from '../../ui/Badge';
import { Notice } from '../../ui/Field';
import { DateText, Ltr } from '../../ui/Ltr';
import { TableWrap } from '../../ui/TableWrap';
import { dollars, historyErrorText, isReversible, type HistoryRow } from '../assistance/money-model';
import { ReverseDialog } from './ReverseDialog';
import { nameOf } from './types';

/**
 * The household's assistance history (Profile.dc.html "Assistance history"): newest first, 50 a page, loaded only when this
 * tab opens. The Distribution column names the distribution an event was collected at (a link for those who can open it) or says Manual entry. A reversed event is struck through with a "Reversed" chip and its reversal row follows with the negative amount.
 */
export function AssistanceHistory({ householdId, countryId, lang, canRequest, canOpenDistribution = false }: { householdId: string; countryId: string; lang: Lang; canRequest: boolean; canOpenDistribution?: boolean }) {
  const { t } = useTranslation();
  const q = useInfiniteQuery({
    queryKey: ['household-assistance', countryId, householdId],
    initialPageParam: '' as string,
    queryFn: ({ pageParam }) => api<Page<HistoryRow>>(
      `/api/households/${encodeURIComponent(householdId)}/assistance${pageParam ? `?cursor=${encodeURIComponent(pageParam)}` : ''}`,
      { headers: { 'x-country-id': countryId } },
    ),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    retry: false,
  });
  const qc = useQueryClient();
  const reload = () => { setAsking(null); void qc.resetQueries({ queryKey: ['household-assistance', countryId, householdId] }); };
  const [asking, setAsking] = useState<string | null>(null);
  const [requested, setRequested] = useState<ReadonlySet<string>>(new Set());
  const rows = q.data?.pages.flatMap((p) => p.items) ?? [];
  const typeLabel = (r: HistoryRow) => (r.type === 'other' && r.typeOther ? r.typeOther : t(`assistance.types.${r.type}`));
  const askRow = rows.find((r) => r.id === asking);
  const failed = q.isError ? historyErrorText(q.error) : null;
  const moreFailed = q.isError && q.data ? failed : null;

  return (
    <section className="card hh-history" id="history" aria-labelledby="hh-history-h">
      <div className="hh-history-head">
        <h2 id="hh-history-h">{t('history.title')}</h2>
        <span className="hh-muted">{t('history.note')}</span>
      </div>
      {failed && !q.data && (
        <Notice kind="error">
          {t(failed.key)}{' '}
          <button type="button" className="compact" onClick={reload}>{t('history.reload')}</button>
        </Notice>
      )}
      {q.isPending && <p className="hh-muted">{t('common.loading')}</p>}
      {q.data && rows.length === 0 && <p className="empty">{t('history.empty')}</p>}
      {rows.length > 0 && (
        <TableWrap label={t('history.title')}>
          <table className="table hh-history-table">
            <thead>
              <tr>
                <th>{t('history.col.date')}</th><th>{t('history.col.program')}</th><th>{t('history.col.distribution')}</th><th>{t('history.col.type')}</th>
                <th>{t('history.col.for')}</th><th>{t('history.col.collectedBy')}</th><th>{t('history.col.method')}</th>
                <th className="num">{t('history.col.amount')}</th><th>{t('history.col.loggedBy')}</th><th>{t('history.col.status')}</th>
                {canRequest && <th>{t('history.col.action')}</th>}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const isReversal = r.reversesEventId !== null;
                return (
                  <tr key={r.id} className={r.status === 'reversed' ? 'is-reversed' : undefined} data-testid={`event-${r.id}`}>
                    <td className="hh-ev-date"><DateText>{formatDay(r.eventDate, lang)}</DateText></td>
                    <td dir="auto">{nameFor(r.program, lang)}</td>
                    <td className={r.distributionId ? 'hh-dist' : 'hh-muted'}>
                      {r.distributionId && r.distributionTitle
                        ? (canOpenDistribution ? <Link to={`/distributions/${encodeURIComponent(r.distributionId)}`} dir="auto">{r.distributionTitle}</Link> : <span dir="auto">{r.distributionTitle}</span>)
                        : t('history.manual')}
                    </td>
                    <td dir="auto">{typeLabel(r)}</td>
                    <td dir="auto" className="hh-name">{nameOf(r.person, lang)}</td>
                    <td dir="auto">{nameOf(r.collectedBy, lang)}</td>
                    <td>{t(`assistance.methods.${r.method}`)}</td>
                    <td className="num">
                      <Ltr>{Money.parse(r.amount, r.currency).toString()} {r.currency}</Ltr>
                      {r.usdAmount && r.currency !== 'USD' && <div className="hh-usd"><Ltr>{t('assistance.approx', { usd: dollars(r.usdAmount) })}</Ltr></div>}
                    </td>
                    <td dir="auto">{r.loggedBy ? nameFor(r.loggedBy, lang) : ''}</td>
                    <td className="hh-ev-status">
                      <span className="hh-chips">
                        {r.status === 'reversed' && <Badge tone="muted" compact>{t('history.reversed')}</Badge>}
                        {isReversal && <Badge tone="info" compact>{t('history.reversal')}</Badge>}
                        {r.flags.map((f) => <Badge key={f} tone="warn" compact>{t(`history.flag.${f}`)}</Badge>)}
                      </span>
                    </td>
                    {canRequest && (
                      <td className="hh-ev-action">
                        {requested.has(r.id) ? <Badge tone="success" compact>{t('history.requested')}</Badge>
                          : isReversible(r) ? <button type="button" className="compact" aria-pressed={asking === r.id} onClick={() => setAsking(r.id)}>{t('history.requestReversal')}</button> : null}
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </TableWrap>
      )}
      {askRow && (
        <ReverseDialog
          key={askRow.id} row={askRow} countryId={countryId} lang={lang} typeLabel={typeLabel(askRow)}
          onClose={() => setAsking(null)}
          onDone={() => { setRequested((s) => new Set(s).add(askRow.id)); setAsking(null); }}
        />
      )}
      {moreFailed && (
        <Notice kind="error">
          {t(moreFailed.key)}{' '}
          <button type="button" className="compact" onClick={reload}>{t('history.reload')}</button>
        </Notice>
      )}
      {q.hasNextPage && !q.isError && <div className="hh-actions"><button type="button" disabled={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>{t('history.loadMore')}</button></div>}
    </section>
  );
}
