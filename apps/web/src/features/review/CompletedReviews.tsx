import { useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router-dom';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ReviewDoneCounts } from '@bms/shared';
import { api } from '../../api/client';
import { nameFor, useCountries, type Page } from '../../api/hooks';
import { BeneficiaryHeader } from '../../app/BeneficiaryHeader';
import { Badge, reviewTone, zakatTone } from '../../ui/Badge';
import { EmptyState } from '../../ui/EmptyState';
import { Notice } from '../../ui/Field';
import { Ltr } from '../../ui/Ltr';
import { Chevron, IconCalendar } from '../../ui/icons';
import { useDismiss } from '../../ui/useDismiss';
import { formatDay, formatNumber, type Lang } from '../../i18n/format';
import { hasPermission, useMe } from '../auth/me';
import { nameOf } from '../beneficiaries/types';
import type { QueueItem } from './DecisionPanel';
import { canUndo, daysAgoText, periodBounds, readDonePeriod, reviewErrorKey, type DonePeriod } from './review-model';

const RANGES = ['1', '7', '30'] as const;

/** Completed reviews (CompletedReviews.dc.html): what was decided in a period, its totals, and Undo on today's own decisions. */
export function CompletedReviews({ country }: { country: { countryId: string; permissions: string[] } }) {
  const { t, i18n } = useTranslation();
  const lang = (i18n.language === 'ar' ? 'ar' : 'en') as Lang;
  const qc = useQueryClient();
  const me = useMe().data;
  const [sp, setSp] = useSearchParams();
  const { countryId, permissions: perms } = country;
  const headers = { 'x-country-id': countryId };
  const period = readDonePeriod(sp);
  const setPeriod = (p: DonePeriod) => setSp((prev) => {
    const next = new URLSearchParams(prev);
    for (const k of ['within', 'from', 'to']) next.delete(k);
    if (p.kind === 'custom') { next.set('from', p.from); next.set('to', p.to); } else if (p.kind !== '7') next.set('within', p.kind);
    return next;
  }, { replace: true });
  const periodKey = JSON.stringify(period);
  // Fixed while the period stays chosen, so "the last 7 days" does not ask again on every render.
  const timeZone = useCountries().data?.items.find((c) => c.id === countryId)?.timeZone;
  const bounds = useMemo(() => new URLSearchParams(periodBounds(period, timeZone ?? 'UTC')).toString(), [periodKey, period.kind === 'custom' ? timeZone : '']);
  const enabled = period.kind !== 'custom' || timeZone !== undefined; // custom days start at the country's midnight

  const totals = useQuery({ queryKey: ['review', 'done-counts', countryId, bounds], queryFn: () => api<ReviewDoneCounts>(`/api/review/done-counts?${bounds}`, { headers }), enabled, retry: false }).data;
  const list = useInfiniteQuery({
    queryKey: ['review', countryId, 'done', bounds],
    initialPageParam: '',
    queryFn: ({ pageParam }) => api<Page<QueueItem>>(`/api/review?view=done&${bounds}${pageParam ? `&cursor=${encodeURIComponent(pageParam)}` : ''}`, { headers }),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    enabled,
    retry: false,
  });
  const programs = useQuery({ queryKey: ['programs'], queryFn: () => api<Page<{ id: string; nameAr: string; nameEn: string }>>('/api/programs?limit=200'), staleTime: 30 * 60_000, retry: false }).data?.items;
  const undo = useMutation({
    mutationFn: (id: string) => api(`/api/review/${id}/undo`, { method: 'POST', headers }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['review'] }),
  });
  const items = list.data?.pages.flatMap((p) => p.items) ?? [];

  const result = (i: QueueItem): string => {
    const d = i.decision;
    if (d?.auto === 'not_needed') return t('review.result.not_needed');
    if (d?.call) return t('review.result.reached');
    if (i.kind === 'program_suggestion') return `${t(`review.result.${d?.decision ?? 'approve'}`)}${i.program ? ` · ${nameFor(i.program, lang)}` : ''}${d?.decision === 'deny' && d.reason ? ` · ${t(`programFit.reasons.${d.reason}`)}` : ''}`;
    if (i.kind !== 'application') return t(`review.result.${i.kind === 'safeguarding_visit' ? 'visit' : i.kind === 'zakat_review' ? 'zakat' : i.kind === 'missing_documents' ? 'documents' : i.kind === 'outside_aid' || i.kind === 'application_needed' ? i.kind : 'handled'}`);
    const more = d?.decision === 'deny' ? [d.reason ? t(`review.denyReasons.${d.reason}`) : ''] : (d?.programIds ?? []).map((id) => { const p = programs?.find((x) => x.id === id); return p ? nameFor(p, lang) : ''; });
    const names = more.filter(Boolean).join(lang === 'ar' ? '، ' : ', ');
    return `${t(`review.result.${d?.decision ?? 'approve'}`)}${names ? ` · ${names}` : ''}`;
  };
  const tone = (i: QueueItem) => (i.kind === 'zakat_review' ? zakatTone(i.decision?.outcome) : i.decision?.decision ? reviewTone(i.decision.decision) : i.kind === 'application' ? reviewTone('approve') : 'neutral');
  const rangeText = period.kind === 'custom' ? t('review.done.between', { from: formatDay(period.from, lang), to: formatDay(period.to, lang) }) : t(`review.done.in.${period.kind}`);

  return (
    <section className="rv-page">
      <BeneficiaryHeader subtitle={t('review.done.subtitle')} />
      <div className="rv-kinds" role="group" aria-label={t('review.done.within')}>
        <span className="rv-within">{t('review.done.within')}</span>
        {RANGES.map((r) => <button key={r} type="button" className="pill" aria-pressed={period.kind === r} onClick={() => setPeriod({ kind: r })}>{t(`review.done.range.${r}`)}</button>)}
        <CustomDates period={period} lang={lang} onApply={setPeriod} />
      </div>
      {totals && (
        <div className="rv-totals" data-testid="done-totals">
          <span className="rv-totals-n">{t('review.done.total', { n: totals.total })}</span>
          <span className="rv-totals-range">{rangeText}</span>
          {(['approve', 'waiting_list', 'deny'] as const).map((k) => <span key={k} className="rv-totals-chip" data-kind={k}>{`${t(`review.result.${k}`)} · ${formatNumber(totals[k], lang)}`}</span>)}
        </div>
      )}
      {list.isError && <Notice kind="error">{t(reviewErrorKey(list.error))}</Notice>}
      {undo.isError && <Notice kind="error">{t(reviewErrorKey(undo.error))}</Notice>}
      {list.isPending && !list.isError && <p>{t('common.loading')}</p>}
      {list.data && items.length === 0 && <EmptyState>{t('review.done.empty')}</EmptyState>}
      {items.length > 0 && (
        <div className="card rv-list">
          {items.map((i) => (
            <article key={i.id} className="rv-item" data-testid="review-item" data-kind={i.kind}>
              <div className="rv-row">
                <div className="rv-main">
                  <div className="rv-title">
                    <h2 className="rv-name" dir="auto">{nameOf(i.household.head, lang) || t('review.noHead')}</h2>
                    <span className="rv-ref">{i.household.refCode ? <Ltr>{i.household.refCode}</Ltr> : <span>({t('review.noRef')})</span>}</span>
                  </div>
                  <p className="rv-meta">
                    {i.kind !== 'application' && `${t(`review.kinds.${i.kind}`)} · `}
                    {i.kind === 'application_needed' && i.person && <><bdi>{nameOf(i.person, lang)}</bdi> · </>}
                    {nameOf(i.decider, lang) ? t('review.done.by', { name: nameOf(i.decider, lang) }) : t('review.done.bySystem')} · {i.decidedAt && daysAgoText(i.decidedAt, lang, timeZone)}
                  </p>
                </div>
                <div className="rv-actions">
                  <span data-testid="review-result"><Badge tone={tone(i)} compact>{result(i)}</Badge></span>
                  {canUndo(i, me?.id) && perms.includes('approve_applications') && <button type="button" className="quiet" disabled={undo.isPending} onClick={() => undo.mutate(i.id)}>{t('review.undo')}</button>}
                  {hasPermission(me, 'records') && <Link className="rv-open rv-open-main" to={`/beneficiaries/${i.household.id}?country=${countryId}`}>{t('review.openRecord')}<Chevron /></Link>}
                </div>
              </div>
            </article>
          ))}
        </div>
      )}
      {list.hasNextPage && <button type="button" className="neutral rv-more" disabled={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>{t('common.loadMore')}</button>}
    </section>
  );
}

function CustomDates({ period, lang, onApply }: { period: DonePeriod; lang: Lang; onApply: (p: DonePeriod) => void }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [from, setFrom] = useState(period.kind === 'custom' ? period.from : '');
  const [to, setTo] = useState(period.kind === 'custom' ? period.to : '');
  const box = useRef<HTMLSpanElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const close = () => setOpen(false);
  useDismiss(open, close, box, button);
  const ok = from !== '' && to !== '' && from <= to;
  return (
    <span className="rv-custom" ref={box}>
      <button ref={button} type="button" className="pill" aria-haspopup="dialog" aria-expanded={open} aria-pressed={period.kind === 'custom'} onClick={() => setOpen(!open)}>
        <IconCalendar />
        {period.kind === 'custom' ? `${formatDay(period.from, lang)} – ${formatDay(period.to, lang)}` : t('review.done.custom')}
      </button>
      {open && (
        <form role="dialog" aria-label={t('review.done.custom')} className="rv-pop" onSubmit={(e) => { e.preventDefault(); if (!ok) return; onApply({ kind: 'custom', from, to }); close(); button.current?.focus(); }}>
          <div className="field"><label className="label" htmlFor="rv-from">{t('review.done.from')}</label><input id="rv-from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></div>
          <div className="field"><label className="label" htmlFor="rv-to">{t('review.done.to')}</label><input id="rv-to" type="date" value={to} onChange={(e) => setTo(e.target.value)} /></div>
          {from && to && from > to && <p className="field-error" role="alert">{t('review.done.order')}</p>}
          <div className="rv-panel-actions">
            <button type="button" className="neutral compact" onClick={() => { close(); button.current?.focus(); }}>{t('review.cancel')}</button>
            <button type="submit" className="primary compact" disabled={!ok}>{t('review.done.apply')}</button>
          </div>
        </form>
      )}
    </span>
  );
}
