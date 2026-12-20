import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router-dom';
import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { REVIEW_KINDS } from '@bms/shared';
import { api } from '../../api/client';
import { apiErrorText } from '../../api/error-text';
import { type Page } from '../../api/hooks';
import { screenCountry } from '../../app/workspace-model';
import { useWorkspace } from '../../app/workspace';
import { WorkspaceGate } from '../../app/WorkspaceGate';
import { Badge, reviewTone, zakatTone } from '../../ui/Badge';
import { EmptyState } from '../../ui/EmptyState';
import { Notice } from '../../ui/Field';
import { Ltr } from '../../ui/Ltr';
import { PageHeader } from '../../ui/PageHeader';
import { localeFor, type Lang } from '../../i18n/format';
import { hasPermission, useMe, type Me } from '../auth/me';
import { nameOf } from '../beneficiaries/types';
import { ZakatStatus } from '../beneficiaries/zakat';
import { ApplicationPanel, SafeguardingPanel, ZakatPanel, type QueueItem } from './DecisionPanel';
import './review.css';
import { DistributionItems } from './DistributionItems';
import { MessagingItems } from './MessagingItems';
import { MoneyItems } from './MoneyItems';
import { canReviewQueue, canSeeDistributions, canSeeMessaging, canSeeMoney, canUndo, reviewErrorKey } from './review-model';

type Mode = 'approve' | 'waiting_list' | 'deny' | 'visit' | 'zakat';
const can = (me: Me | undefined, countryId: string, p: string) => Boolean(me?.countries.find((c) => c.countryId === countryId)?.permissions.includes(p));

export function Review() {
  const { t } = useTranslation();
  const me = useMe().data;
  const allowed = (me?.countries ?? []).filter((c) => canReviewQueue(c.permissions) || canSeeMoney(c.permissions));
  const [sp] = useSearchParams();
  const at = screenCountry(useWorkspace().value, allowed);
  if (at.kind !== 'ok') return <WorkspaceGate className="rv-page" title={t('review.title')} kind={at.kind} />;
  // Keyed by country: a workspace switch closes any open decision panel and starts the queue afresh.
  // Finance (no queue permission) always lands on the Money view; the Money view needs approve_overrides or a ledger permission.
  const perms = at.country.permissions;
  // The Distributions view needs approve_overrides; without it the link is not shown and the address falls through to the queue.
  if (canSeeDistributions(perms) && sp.get('view') === 'distributions') return <DistributionsView key={at.country.countryId} countryId={at.country.countryId} />;
  if (canSeeMessaging(perms) && sp.get('view') === 'messaging') return <MessagingView key={at.country.countryId} countryId={at.country.countryId} perms={perms} />;
  if (canSeeMoney(perms) && (sp.get('view') === 'money' || !canReviewQueue(perms))) return <MoneyView key={at.country.countryId} countryId={at.country.countryId} perms={perms} />;
  return <ReviewQueue key={at.country.countryId} country={at.country} />;
}

function MoneyView({ countryId, perms }: { countryId: string; perms: readonly string[] }) {
  const { t, i18n } = useTranslation();
  const me = useMe().data;
  return (
    <section className="rv-page">
      <PageHeader title={t('review.title')} />
      <MoneyItems countryId={countryId} userId={me?.id} perms={perms} lang={(i18n.language === 'ar' ? 'ar' : 'en') as Lang} />
    </section>
  );
}

function MessagingView({ countryId, perms }: { countryId: string; perms: readonly string[] }) {
  const { t } = useTranslation();
  return (
    <section className="rv-page">
      <PageHeader title={t('review.title')} />
      <MessagingItems countryId={countryId} perms={perms} />
    </section>
  );
}

function DistributionsView({ countryId }: { countryId: string }) {
  const { t, i18n } = useTranslation();
  return (
    <section className="rv-page">
      <PageHeader title={t('review.title')} />
      <DistributionItems countryId={countryId} lang={(i18n.language === 'ar' ? 'ar' : 'en') as Lang} />
    </section>
  );
}

function ReviewQueue({ country }: { country: { countryId: string } }) {
  const { t, i18n } = useTranslation();
  const lang = (i18n.language === 'ar' ? 'ar' : 'en') as Lang;
  const qc = useQueryClient();
  const me = useMe().data;
  const [sp, setSp] = useSearchParams();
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
  // The view (open/done) is switched by the shell's tab row; an open decision panel closes with it.
  const [panelView, setPanelView] = useState(view);
  if (panelView !== view) {
    setPanelView(view);
    setPanel(null);
  }

  const countryId = country.countryId;
  const list = useInfiniteQuery({
    queryKey: ['review', countryId, view, kind, mine],
    initialPageParam: '',
    queryFn: ({ pageParam }) => {
      const p = new URLSearchParams({ view });
      if (kind) p.set('kind', kind);
      if (mine) p.set('mine', 'true');
      if (pageParam) p.set('cursor', pageParam);
      return api<Page<QueueItem>>(`/api/review?${p}`, { headers: { 'x-country-id': countryId } });
    },
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    retry: false,
  });
  const items = list.data?.pages.flatMap((p) => p.items) ?? [];

  const undo = useMutation({
    mutationFn: (id: string) => api(`/api/review/${id}/undo`, { method: 'POST', headers: { 'x-country-id': countryId } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['review'] }),
  });

  // A message problem or a family's reply marked as dealt with: the same body, one route per kind.
  const handled = useMutation({
    mutationFn: ({ id, kind }: { id: string; kind: 'message_problem' | 'reply' }) => api(`/api/review/${id}/${kind === 'reply' ? 'reply' : 'message-problem'}/handled`, { method: 'POST', json: {}, headers: { 'x-country-id': countryId, 'Idempotency-Key': crypto.randomUUID() } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['review'] }),
  });

  const day = (iso: string) => new Intl.DateTimeFormat(localeFor(lang), { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(iso));
  const close = () => setPanel(null);
  const resultKey = (i: QueueItem): string | null => {
    if (!i.decision) return null;
    if (i.kind === 'application') return `review.result.${i.decision.decision ?? 'approve'}`;
    if (i.kind === 'message_problem' || i.kind === 'reply') return 'review.result.handled';
    return i.kind === 'safeguarding_visit' ? 'review.result.visit' : i.kind === 'zakat_review' ? 'review.result.zakat' : null;
  };

  const kindTone = { application: 'info', safeguarding_visit: 'warn', missing_documents: 'neutral', zakat_review: 'tag', message_problem: 'warn', reply: 'info' } as const;
  const pill = (on: boolean) => ({ className: 'pill', 'aria-pressed': on, type: 'button' as const });

  return (
    <section className="rv-page">
      <PageHeader
        title={t('review.title')}
        actions={(
          <div className="rv-scope" role="group" aria-label={t('review.scope')}>
            <button {...pill(!mine)} onClick={() => setParam('mine', '')}>{t('review.allCountry')}</button>
            <button {...pill(mine)} onClick={() => setParam('mine', 'true')}>{t('review.mine')}</button>
          </div>
        )}
      />
      <p className="rv-intro">{t('review.intro')}</p>
      <ul className="chips rv-kinds" aria-label={t('review.kindsLabel')}>
        <li><button {...pill(kind === '')} onClick={() => setParam('kind', '')}>{t('review.allKinds')}</button></li>
        {REVIEW_KINDS.map((k) => (
          <li key={k}><button {...pill(kind === k)} onClick={() => setParam('kind', k)}>{t(`review.kinds.${k}`)}</button></li>
        ))}
      </ul>

      {list.isError && <Notice kind="error">{t(reviewErrorKey(list.error))}</Notice>}
      {handled.isError && <Notice kind="error">{apiErrorText(handled.error, t)}</Notice>}
      {undo.isError && <Notice kind="error">{t(reviewErrorKey(undo.error))}</Notice>}
      {list.isPending && !list.isError && <p>{t('common.loading')}</p>}
      {list.data && items.length === 0 && <EmptyState>{t('review.empty')}</EmptyState>}
      {items.map((i) => {
        const isApprover = can(me, country.countryId, 'approve_applications');
        const result = resultKey(i);
        const outcome = i.decision?.decision ?? i.decision?.outcome ?? '';
        const tone = i.kind === 'zakat_review' ? zakatTone(outcome) : reviewTone(i.kind === 'application' ? (i.decision?.decision ?? 'approve') : outcome);
        return (
          <article key={i.id} className="card rv-item" data-testid="review-item" data-kind={i.kind}>
            <div className="rv-row">
              <div className="rv-main">
                <div className="rv-title">
                  <Badge tone={kindTone[i.kind]} compact>{t(`review.kinds.${i.kind}`)}</Badge>
                  <h3 className="rv-name" dir="auto">{nameOf(i.household.head, lang) || t('review.noHead')}</h3>
                  <span className="rv-ref">{i.household.refCode ? <Ltr>{i.household.refCode}</Ltr> : <span>({t('review.noRef')})</span>}</span>
                </div>
                {i.person && <p className="rv-meta">{t('review.person')}: <span dir="auto">{nameOf(i.person, lang)}</span></p>}
                {i.zakat && <p className="rv-meta">{t('review.zakatNow')}: <ZakatStatus status={i.zakat.status} /></p>}
                <p className="rv-meta">{i.status === 'open' ? t('review.waitingSince', { date: day(i.createdAt) }) : t('review.decidedOn', { date: i.decidedAt ? day(i.decidedAt) : '' })}</p>
              </div>
              <div className="rv-actions">
                {i.status === 'done' && result && <span data-testid="review-result"><Badge tone={tone}>{t(result)}</Badge></span>}
                {i.status === 'open' && i.kind === 'application' && isApprover && (
                  <>
                    <button type="button" className="primary compact" onClick={() => setPanel({ id: i.id, mode: 'approve' })}>{t('review.approve')}</button>
                    <button type="button" className="compact" onClick={() => setPanel({ id: i.id, mode: 'waiting_list' })}>{t('review.waitingList')}</button>
                    <button type="button" className="compact rv-deny" onClick={() => setPanel({ id: i.id, mode: 'deny' })}>{t('review.deny')}</button>
                  </>
                )}
                {i.status === 'open' && i.kind === 'safeguarding_visit' && isApprover && <button type="button" className="primary compact" onClick={() => setPanel({ id: i.id, mode: 'visit' })}>{t('review.recordVisit')}</button>}
                {i.status === 'open' && i.kind === 'zakat_review' && can(me, country.countryId, 'zakat_review') && <button type="button" className="primary compact" onClick={() => setPanel({ id: i.id, mode: 'zakat' })}>{t('review.decideZakat')}</button>}
                {i.status === 'open' && i.kind === 'message_problem' && can(me, country.countryId, 'messages') && (
                  <>
                    <Link className="rv-open" to="/messages?tab=attention">{t('review.openMessages')}</Link>
                    <button type="button" className="primary compact" disabled={handled.isPending} onClick={() => handled.mutate({ id: i.id, kind: 'message_problem' })}>{t('review.markHandled')}</button>
                  </>
                )}
                {i.status === 'open' && i.kind === 'reply' && can(me, country.countryId, 'beneficiaries') && (
                  <>
                    <Link className="rv-open" to={`/beneficiaries/${i.household.id}?country=${country.countryId}&tab=reach`}>{t('review.readReply')}</Link>
                    <button type="button" className="primary compact" disabled={handled.isPending} onClick={() => handled.mutate({ id: i.id, kind: 'reply' })}>{t('review.markHandled')}</button>
                  </>
                )}
                {canUndo(i, me?.id) && isApprover && <button type="button" className="quiet" disabled={undo.isPending} onClick={() => undo.mutate(i.id)}>{t('review.undo')}</button>}
                {hasPermission(me, 'records') && <Link className="rv-open" to={`/beneficiaries/${i.household.id}?country=${country.countryId}`}>{t('review.openRecord')}</Link>}
              </div>
            </div>
            {panel?.id === i.id && (panel.mode === 'visit' ? <SafeguardingPanel item={i} countryId={country.countryId} onClose={close} /> : panel.mode === 'zakat' ? <ZakatPanel item={i} countryId={country.countryId} onClose={close} /> : <ApplicationPanel item={i} countryId={country.countryId} mode={panel.mode} onClose={close} />)}
          </article>
        );
      })}
      {list.hasNextPage && <button type="button" className="neutral rv-more" disabled={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>{t('common.loadMore')}</button>}
    </section>
  );
}
