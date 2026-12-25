import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { MisuseEventKind, MisuseSignal } from '@bms/shared';
import { api } from '../../api/client';
import { apiErrorText } from '../../api/error-text';
import { nameFor, useCountries, type Page } from '../../api/hooks';
import { dateText, formatDate, type Lang } from '../../i18n/format';
import { Badge } from '../../ui/Badge';
import { Field, Notice } from '../../ui/Field';
import { TextInput } from '../../ui/inputs';
import { DateText, Ltr } from '../../ui/Ltr';
import { TableWrap } from '../../ui/TableWrap';

interface PersonName { nameEn: string; nameAr: string | null }
interface Alert {
  id: string; countryId: string; person: PersonName; aboutYou: boolean; signal: MisuseSignal; count: number; limit: number; from: string; to: string;
  createdAt: string; reviewedAt: string | null; reviewedBy: PersonName | null; note: string | null;
}
interface Detail extends Alert { events: Array<{ at: string; kind: MisuseEventKind; refCode: string | null; rows: number | null }>; more: boolean; opensKept: boolean }

/** The words of an alert, in its country's time. */
function useAlertText() {
  const { t, i18n } = useTranslation();
  const lang = (i18n.language === 'ar' ? 'ar' : 'en') as Lang;
  const viewerTz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const countries = useCountries().data?.items ?? [];
  const zone = (a: Alert) => countries.find((c) => c.id === a.countryId)?.timeZone ?? 'UTC';
  const name = (p: PersonName) => (lang === 'ar' && p.nameAr ? p.nameAr : p.nameEn);
  const at = (a: Alert, iso: string) => formatDate(new Date(iso), zone(a), viewerTz, lang);
  return {
    name, at,
    country: (a: Alert) => { const c = countries.find((x) => x.id === a.countryId); return c ? nameFor(c, lang) : ''; },
    what: (a: Alert) => t(`audit.alerts.text.${a.signal}`, { name: name(a.person), count: a.count, from: dateText(new Date(a.from), lang, zone(a), true), to: at(a, a.to) }),
  };
}

/** The misuse alerts, newest first; `alertId` opens one of them. */
export function Alerts({ alertId, open }: { alertId: string | null; open: (id: string | null) => void }) {
  return alertId ? <AlertPage key={alertId} id={alertId} back={() => open(null)} /> : <AlertList open={open} />;
}

function AlertList({ open }: { open: (id: string) => void }) {
  const { t } = useTranslation();
  const text = useAlertText();
  const q = useInfiniteQuery({
    queryKey: ['alerts'],
    initialPageParam: '',
    queryFn: ({ pageParam }) => api<Page<Alert>>(`/api/alerts?limit=50${pageParam ? `&cursor=${encodeURIComponent(pageParam)}` : ''}`),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  const rows = q.data?.pages.flatMap((p) => p.items) ?? [];
  return (
    <>
      <p className="au-hint">{t('audit.alerts.intro')}</p>
      {q.isPending ? <p>{t('common.loading')}</p> : q.isError ? <Notice kind="error">{apiErrorText(q.error, t)}</Notice> : rows.length === 0 ? <p>{t('audit.alerts.none')}</p> : (
        <div className="card au-list">
          <TableWrap>
            <table className="table au-table">
              <thead><tr><th>{t('audit.alerts.when')}</th><th>{t('audit.alerts.about')}</th><th>{t('audit.alerts.what')}</th><th>{t('audit.alerts.limit')}</th><th>{t('audit.alerts.status')}</th><th /></tr></thead>
              <tbody>
                {rows.map((a) => (
                  <tr key={a.id}>
                    <td className="au-when"><DateText>{text.at(a, a.createdAt)}</DateText></td>
                    <td><bdi>{text.name(a.person)}</bdi><div className="au-hint">{text.country(a)}</div></td>
                    <td>{text.what(a)}</td>
                    <td>{t(`audit.alerts.limitText.${a.signal}`, { limit: a.limit })}</td>
                    <td>
                      <Badge tone={a.reviewedAt ? 'neutral' : 'warn'}>{t(a.reviewedAt ? 'audit.alerts.reviewed' : 'audit.alerts.toReview')}</Badge>
                      {a.reviewedBy && <div className="au-hint"><bdi>{text.name(a.reviewedBy)}</bdi></div>}
                    </td>
                    <td><button type="button" className="neutral compact" onClick={() => open(a.id)}>{t('audit.alerts.open')}</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        </div>
      )}
      {q.hasNextPage && <button type="button" className="neutral au-more" disabled={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>{t('common.loadMore')}</button>}
    </>
  );
}

function AlertPage({ id, back }: { id: string; back: () => void }) {
  const { t } = useTranslation();
  const text = useAlertText();
  const qc = useQueryClient();
  const [note, setNote] = useState('');
  const q = useQuery({ queryKey: ['alerts', id], queryFn: () => api<Detail>(`/api/alerts/${encodeURIComponent(id)}`), retry: false });
  const review = useMutation({
    mutationFn: () => api(`/api/alerts/${encodeURIComponent(id)}/review`, { method: 'POST', json: { note } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['alerts'] }),
  });
  const a = q.data;
  return (
    <>
      <button type="button" className="neutral compact au-more" onClick={back}>{t('audit.alerts.back')}</button>
      {q.isPending ? <p>{t('common.loading')}</p> : !a ? <Notice kind="error">{apiErrorText(q.error, t)}</Notice> : (
        <>
          <article className="card au-alert">
            <div className="au-what">
              <h2><bdi>{text.name(a.person)}</bdi></h2>
              <Badge tone="info">{text.country(a)}</Badge>
              <Badge tone={a.reviewedAt ? 'neutral' : 'warn'}>{t(a.reviewedAt ? 'audit.alerts.reviewed' : 'audit.alerts.toReview')}</Badge>
            </div>
            <p>{text.what(a)} {t('audit.alerts.normal')}</p>
            <p className="au-hint">{t('audit.alerts.limit')}: {t(`audit.alerts.limitText.${a.signal}`, { limit: a.limit })}</p>
            {a.reviewedAt && a.reviewedBy ? (
              <>
                <p>{t('audit.alerts.reviewedBy', { name: text.name(a.reviewedBy), at: text.at(a, a.reviewedAt) })}</p>
                {a.note && <p dir="auto">{a.note}</p>}
              </>
            ) : a.aboutYou ? <p>{t('audit.alerts.aboutYou')}</p> : (
              <form onSubmit={(e) => { e.preventDefault(); review.mutate(); }}>
                <Field id="au-note" label={t('audit.alerts.note')}>{(i) => <><TextInput id={i} value={note} maxLength={1000} aria-describedby="au-note-hint" onValueChange={setNote} /><small id="au-note-hint" className="au-hint">{t('audit.alerts.noteHint')}</small></>}</Field>
                <button type="submit" className="primary" disabled={review.isPending}>{t('audit.alerts.review')}</button>
                {review.isError && <Notice kind="error">{apiErrorText(review.error, t)}</Notice>}
              </form>
            )}
          </article>
          <article className="card au-alert">
            <h3>{t('audit.alerts.behind')}</h3>
            {!a.opensKept && <p>{t('audit.alerts.notKept')}</p>}
            {a.more && <p className="au-hint">{t('audit.alerts.more')}</p>}
            {a.events.length === 0 ? a.opensKept && <p>{t('audit.alerts.nothingLeft')}</p> : (
              <TableWrap>
                <table className="table">
                  <thead><tr><th>{t('audit.alerts.when')}</th><th>{t('audit.alerts.what')}</th><th>{t('audit.alerts.record')}</th></tr></thead>
                  <tbody>
                    {a.events.map((e, i) => (
                      <tr key={i}>
                        <td className="au-when"><DateText>{text.at(a, e.at)}</DateText></td>
                        <td>{t(`audit.alerts.event.${e.kind}`)}</td>
                        <td>{e.refCode ? <Ltr>{e.refCode}</Ltr> : e.rows !== null ? t('audit.alerts.rows', { count: e.rows }) : e.kind === 'open' || e.kind === 'id' ? t('audit.alerts.noRef') : ''}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableWrap>
            )}
          </article>
        </>
      )}
    </>
  );
}
