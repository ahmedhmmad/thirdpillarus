import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router-dom';
import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { REVIEW_KINDS } from '@bms/shared';
import { api } from '../../api/client';
import { nameFor, useCountries, type Page } from '../../api/hooks';
import { Notice } from '../../ui/Field';
import { Ltr } from '../../ui/Ltr';
import { localeFor, type Lang } from '../../i18n/format';
import { hasPermission, useMe, type Me } from '../auth/me';
import { nameOf } from '../beneficiaries/types';
import { ZakatStatus } from '../beneficiaries/zakat';
import { ApplicationPanel, SafeguardingPanel, ZakatPanel, type QueueItem } from './DecisionPanel';
import { canUndo, reviewErrorKey } from './review-model';

type Mode = 'approve' | 'waiting_list' | 'deny' | 'visit' | 'zakat';
const can = (me: Me | undefined, countryId: string, p: string) => Boolean(me?.countries.find((c) => c.countryId === countryId)?.permissions.includes(p));

export function Review() {
  const { t, i18n } = useTranslation();
  const lang = (i18n.language === 'ar' ? 'ar' : 'en') as Lang;
  const qc = useQueryClient();
  const me = useMe().data;
  const countries = useCountries().data?.items;
  const allowed = (me?.countries ?? []).filter((c) => c.permissions.includes('beneficiaries') || c.permissions.includes('zakat_review'));
  const [sp, setSp] = useSearchParams();
  const country = allowed.find((c) => c.countryId === sp.get('country')) ?? allowed[0];
  const view = sp.get('view') === 'done' ? 'done' : 'open';
  const kind = REVIEW_KINDS.find((k) => k === sp.get('kind')) ?? '';
  const mine = sp.get('mine') === 'true';
  const setParam = (k: string, v: string) =>
    setSp((prev) => {
      const next = new URLSearchParams(prev);
      if (v) next.set(k, v);
      else next.delete(k);
      return next;
    }, { replace: true });
  const [panel, setPanel] = useState<{ id: string; mode: Mode } | null>(null);

  const countryId = country?.countryId;
  const list = useInfiniteQuery({
    queryKey: ['review', countryId, view, kind, mine],
    enabled: Boolean(countryId),
    initialPageParam: '',
    queryFn: ({ pageParam }) => {
      const p = new URLSearchParams({ view });
      if (kind) p.set('kind', kind);
      if (mine) p.set('mine', 'true');
      if (pageParam) p.set('cursor', pageParam);
      return api<Page<QueueItem>>(`/api/review?${p}`, { headers: { 'x-country-id': countryId! } });
    },
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    retry: false,
  });
  const items = list.data?.pages.flatMap((p) => p.items) ?? [];

  const undo = useMutation({
    mutationFn: (id: string) => api(`/api/review/${id}/undo`, { method: 'POST', headers: { 'x-country-id': countryId! } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['review'] }),
  });

  if (!country) {
    return (
      <section>
        <h1>{t('review.title')}</h1>
        <p role="alert">{t('common.forbidden')}</p>
      </section>
    );
  }
  const day = (iso: string) => new Intl.DateTimeFormat(localeFor(lang), { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(iso));
  const close = () => setPanel(null);
  const resultKey = (i: QueueItem): string | null => {
    if (!i.decision) return null;
    if (i.kind === 'application') return `review.result.${i.decision.decision ?? 'approve'}`;
    return i.kind === 'safeguarding_visit' ? 'review.result.visit' : i.kind === 'zakat_review' ? 'review.result.zakat' : null;
  };

  return (
    <section>
      <h1>{t('review.title')}</h1>
      <p>{t('review.intro')}</p>
      <div className="grid">
        {allowed.length > 1 && (
          <div className="field">
            <label className="label" htmlFor="rv-country">{t('common.country')}</label>
            <select id="rv-country" value={country.countryId} onChange={(e) => { setPanel(null); setParam('country', e.target.value); }}>
              {allowed.map((c) => {
                const row = countries?.find((x) => x.id === c.countryId);
                return <option key={c.countryId} value={c.countryId}>{row ? nameFor(row, lang) : c.code}</option>;
              })}
            </select>
          </div>
        )}
        <div className="field" role="group" aria-label={t('review.views.open')}>
          {(['open', 'done'] as const).map((v) => (
            <button key={v} type="button" aria-pressed={view === v} className={view === v ? 'primary' : ''} onClick={() => { setPanel(null); setParam('view', v === 'open' ? '' : v); }}>{t(`review.views.${v}`)}</button>
          ))}
        </div>
        <div className="field" role="group" aria-label={t('review.scope')}>
          <button type="button" aria-pressed={!mine} className={!mine ? 'primary' : ''} onClick={() => setParam('mine', '')}>{t('review.allCountry')}</button>{' '}
          <button type="button" aria-pressed={mine} className={mine ? 'primary' : ''} onClick={() => setParam('mine', 'true')}>{t('review.mine')}</button>
        </div>
      </div>
      <ul className="chips" aria-label={t('review.kindsLabel')}>
        <li><button type="button" aria-pressed={kind === ''} className={kind === '' ? 'primary' : ''} onClick={() => setParam('kind', '')}>{t('review.allKinds')}</button></li>
        {REVIEW_KINDS.map((k) => (
          <li key={k}><button type="button" aria-pressed={kind === k} className={kind === k ? 'primary' : ''} onClick={() => setParam('kind', k)}>{t(`review.kinds.${k}`)}</button></li>
        ))}
      </ul>

      {list.isError && <Notice kind="error">{t(reviewErrorKey(list.error))}</Notice>}
      {undo.isError && <Notice kind="error">{t(reviewErrorKey(undo.error))}</Notice>}
      {list.isPending && !list.isError && <p>{t('common.loading')}</p>}
      {list.data && items.length === 0 && <p>{t('review.empty')}</p>}
      {items.map((i) => {
        const isApprover = can(me, country.countryId, 'approve_applications');
        const result = resultKey(i);
        return (
          <article key={i.id} className="card" data-testid="review-item" data-kind={i.kind}>
            <p><strong>{t(`review.kinds.${i.kind}`)}</strong></p>
            <p dir="auto">{nameOf(i.household.head, lang) || t('review.noHead')} {i.household.refCode ? <Ltr>{i.household.refCode}</Ltr> : <span>({t('review.noRef')})</span>}</p>
            {i.person && <p>{t('review.person')}: <span dir="auto">{nameOf(i.person, lang)}</span></p>}
            {i.zakat && <p>{t('review.zakatNow')}: <ZakatStatus status={i.zakat.status} /></p>}
            <p>{i.status === 'open' ? t('review.waitingSince', { date: day(i.createdAt) }) : t('review.decidedOn', { date: i.decidedAt ? day(i.decidedAt) : '' })}</p>
            {i.status === 'done' && result && <p><span className="chip" data-testid="review-result">{t(result)}</span></p>}
            <p>
              {i.status === 'open' && i.kind === 'application' && isApprover && (
                <>
                  <button type="button" onClick={() => setPanel({ id: i.id, mode: 'approve' })}>{t('review.approve')}</button>{' '}
                  <button type="button" onClick={() => setPanel({ id: i.id, mode: 'waiting_list' })}>{t('review.waitingList')}</button>{' '}
                  <button type="button" className="danger" onClick={() => setPanel({ id: i.id, mode: 'deny' })}>{t('review.deny')}</button>{' '}
                </>
              )}
              {i.status === 'open' && i.kind === 'safeguarding_visit' && isApprover && <button type="button" onClick={() => setPanel({ id: i.id, mode: 'visit' })}>{t('review.recordVisit')}</button>}
              {i.status === 'open' && i.kind === 'zakat_review' && can(me, country.countryId, 'zakat_review') && <button type="button" onClick={() => setPanel({ id: i.id, mode: 'zakat' })}>{t('review.decideZakat')}</button>}
              {canUndo(i, me?.id) && isApprover && <button type="button" disabled={undo.isPending} onClick={() => undo.mutate(i.id)}>{t('review.undo')}</button>}{' '}
              {hasPermission(me, 'records') && <Link to={`/beneficiaries/${i.household.id}?country=${country.countryId}`}>{t('review.openRecord')}</Link>}
            </p>
            {panel?.id === i.id && (panel.mode === 'visit' ? <SafeguardingPanel item={i} countryId={country.countryId} onClose={close} /> : panel.mode === 'zakat' ? <ZakatPanel item={i} countryId={country.countryId} onClose={close} /> : <ApplicationPanel item={i} countryId={country.countryId} mode={panel.mode} onClose={close} />)}
          </article>
        );
      })}
      {list.hasNextPage && <button type="button" disabled={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>{t('common.loadMore')}</button>}
    </section>
  );
}
