import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router-dom';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { REVIEW_KINDS } from '@bms/shared';
import { api } from '../../api/client';
import { apiErrorText } from '../../api/error-text';
import { nameFor, useCountries, type Page } from '../../api/hooks';
import { BeneficiaryGate, BeneficiaryHeader } from '../../app/BeneficiaryHeader';
import { useReviewCounts } from '../../app/review-counts';
import { screenCountry } from '../../app/workspace-model';
import { useWorkspace } from '../../app/workspace';
import { Badge, type Tone } from '../../ui/Badge';
import { EmptyState } from '../../ui/EmptyState';
import { Notice } from '../../ui/Field';
import { Ltr } from '../../ui/Ltr';
import { formatNumber, type Lang } from '../../i18n/format';
import { canAnswerReplies, useMe } from '../auth/me';
import { nameOf } from '../beneficiaries/types';
import { ZakatStatus } from '../beneficiaries/zakat';
import { homeErrorKey, type HomeMatch, type HomeMatchesView } from '../home-matches/HomeMatches';
import { CompletedReviews } from './CompletedReviews';
import { ApplicationPanel, SafeguardingPanel, ZakatPanel, type QueueItem } from './DecisionPanel';
import { InvitePanel } from '../invitations/InvitePanel';
import { AidReviewed, ApplicationNeededDone, CallInfo, DenySuggestionPanel, LogCallPanel, OutsideAidPanel, SuggestionActions } from './KindPanels';
import './review.css';
import { DistributionItems } from './DistributionItems';
import { MessagingItems } from './MessagingItems';
import { MoneyItems } from './MoneyItems';
import { canReviewQueue, canSeeDistributions, canSeeMessaging, canSeeMoney, daysWaiting, fitPath, isLate, isOverdue, itemText, matchName, reviewErrorKey } from './review-model';

type Mode = 'approve' | 'waiting_list' | 'deny' | 'visit' | 'zakat' | 'aid' | 'deny_suggestion' | 'share' | 'call';
type Country = { countryId: string; permissions: string[] };
/** The queue, and the lists with their own screens: money, distributions, messaging. */
type View = 'queue' | 'money' | 'distributions' | 'messaging';

const KIND_TONE: Record<QueueItem['kind'], Tone> = { application: 'solid', safeguarding_visit: 'danger', missing_documents: 'warn', zakat_review: 'tag', message_problem: 'warn', reply: 'info', outside_aid: 'warn', program_suggestion: 'info', application_needed: 'info' };

export function Review() {
  const me = useMe().data;
  const allowed = (me?.countries ?? []).filter((c) => canReviewQueue(c.permissions) || canSeeMoney(c.permissions));
  const [sp] = useSearchParams();
  const at = screenCountry(useWorkspace().value, allowed);
  if (at.kind !== 'ok') return <BeneficiaryGate className="rv-page" kind={at.kind} />;
  // Keyed by country: a workspace switch closes any open decision panel and starts the queue afresh.
  const { countryId, permissions: perms } = at.country;
  if (sp.get('view') === 'done' && canReviewQueue(perms)) return <CompletedReviews key={countryId} country={at.country} />;
  // Finance (no queue permission) always lands on Money. A view the user may not see falls through to the queue.
  const view: View = canSeeDistributions(perms) && sp.get('view') === 'distributions' ? 'distributions'
    : canSeeMessaging(perms) && sp.get('view') === 'messaging' ? 'messaging'
    : canSeeMoney(perms) && (sp.get('view') === 'money' || !canReviewQueue(perms)) ? 'money' : 'queue';
  return <OpenReviews key={countryId} country={at.country} view={view} />;
}

const pill = (on: boolean) => ({ className: 'pill', 'aria-pressed': on, type: 'button' as const });

function OpenReviews({ country, view }: { country: Country; view: View }) {
  const { t, i18n } = useTranslation();
  const lang = (i18n.language === 'ar' ? 'ar' : 'en') as Lang;
  const me = useMe().data;
  const { countryId, permissions: perms } = country;
  const row = useCountries().data?.items.find((c) => c.id === countryId);
  const [sp, setSp] = useSearchParams();
  const kind = [...REVIEW_KINDS, 'same_home' as const].find((k) => k === sp.get('kind')) ?? '';
  const mine = view === 'queue' && sp.get('mine') === 'true';
  const queue = canReviewQueue(perms);
  const counts = useReviewCounts(queue ? [countryId] : [], mine).data;

  const setParams = (changes: Record<string, string>) => setSp((prev) => {
    const next = new URLSearchParams(prev);
    for (const [k, v] of Object.entries(changes)) if (v) next.set(k, v); else next.delete(k);
    return next;
  }, { replace: true });

  // The kinds the user may see; the counts say the same once they are here.
  const kinds = (['application', 'program_suggestion', 'same_home', 'missing_documents', 'safeguarding_visit', 'zakat_review', 'message_problem', 'application_needed', 'outside_aid', 'reply'] as const)
    .filter((k) => perms.includes(k === 'zakat_review' ? 'zakat_review' : 'beneficiaries'));
  const views = ([['money', canSeeMoney(perms)], ['distributions', canSeeDistributions(perms)], ['messaging', canSeeMessaging(perms)]] as const).filter(([, on]) => on).map(([v]) => v);
  const withCount = (label: string, n: number | undefined) => (n === undefined ? label : `${label} · ${formatNumber(n, lang)}`);

  return (
    <section className="rv-page">
      <BeneficiaryHeader
        subtitle={t('review.intro')}
        actions={view === 'queue' && (
          <div className="rv-scope" role="group" aria-label={t('review.scope')}>
            <button {...pill(!mine)} onClick={() => setParams({ mine: '' })}>{row ? t('review.allIn', { country: nameFor(row, lang) }) : t('review.allCountry')}</button>
            <button {...pill(mine)} onClick={() => setParams({ mine: 'true' })}>{t('review.mine')}</button>
          </div>
        )}
      />
      {(queue ? kinds.length + 1 : 0) + views.length > 1 && (
        <div className="rv-kinds" role="group" aria-label={t('review.kindsLabel')}>
          {queue && <button {...pill(view === 'queue' && kind === '')} onClick={() => setParams({ kind: '', view: '' })}>{withCount(t('review.allKinds'), counts?.total)}</button>}
          {queue && kinds.map((k) => (
            <button key={k} {...pill(view === 'queue' && kind === k)} onClick={() => setParams({ kind: k, view: '' })}>{withCount(t(`review.kinds.${k}`), counts?.kinds[k])}</button>
          ))}
          {views.map((v) => <button key={v} {...pill(view === v)} onClick={() => setParams({ kind: '', mine: '', view: v })}>{t(`review.views.${v}`)}</button>)}
        </div>
      )}
      {view === 'money' && <MoneyItems countryId={countryId} userId={me?.id} perms={perms} lang={lang} />}
      {view === 'distributions' && <DistributionItems countryId={countryId} perms={perms} lang={lang} />}
      {view === 'messaging' && <MessagingItems countryId={countryId} perms={perms} />}
      {view === 'queue' && <Queue key={`${kind}|${mine}`} country={country} kind={kind} mine={mine} lang={lang} />}
    </section>
  );
}

/** One white card of rows. Pairs that may share a home come from their own list and are compared on their own page. */
export function Queue({ country, kind, mine, lang }: { country: Country; kind: string; mine: boolean; lang: Lang }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const { countryId, permissions: perms } = country;
  const headers = { 'x-country-id': countryId };
  const [panel, setPanel] = useState<{ id: string; mode: Mode } | null>(null);
  const list = useInfiniteQuery({
    queryKey: ['review', countryId, 'open', kind, mine],
    initialPageParam: '',
    queryFn: ({ pageParam }) => {
      const p = new URLSearchParams({ view: 'open' });
      if (kind) p.set('kind', kind);
      if (mine) p.set('mine', 'true');
      if (pageParam) p.set('cursor', pageParam);
      return api<Page<QueueItem>>(`/api/review?${p}`, { headers });
    },
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    enabled: kind !== 'same_home',
    retry: false,
  });
  const homes = useQuery({
    queryKey: ['home-matches', countryId], queryFn: () => api<HomeMatchesView>('/api/home-matches', { headers }),
    enabled: perms.includes('beneficiaries') && (kind === '' || kind === 'same_home'), retry: false,
  });
  // A message problem or a family's reply marked as dealt with: the same body, one route per kind.
  const handled = useMutation({
    mutationFn: ({ id, kind: k }: { id: string; kind: 'message_problem' | 'reply' }) => api(`/api/review/${id}/${k === 'reply' ? 'reply' : 'message-problem'}/handled`, { method: 'POST', json: {}, headers: { ...headers, 'Idempotency-Key': crypto.randomUUID() } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['review'] }),
  });

  const items = list.data?.pages.flatMap((p) => p.items) ?? [];
  const pairs = (homes.data?.items ?? []).filter((m) => (m.status === 'open' || m.status === 'visit') && (!mine || m.mine));
  const loading = (list.isLoading || homes.isLoading) && items.length + pairs.length === 0;
  const isApprover = perms.includes('approve_applications');
  const records = perms.includes('records');
  const record = (i: QueueItem) => `/beneficiaries/${i.household.id}?country=${countryId}`;
  const close = () => setPanel(null);
  const titleOf = (i: QueueItem) => {
    const head = nameOf(i.household.head, lang) || t('review.noHead');
    return i.kind === 'application_needed' && i.person ? t('review.applicant', { person: nameOf(i.person, lang) || t('review.noHead'), head }) : head;
  };
  const canEdit = perms.includes('records_edit');
  const toggle = (id: string, mode: Mode) => setPanel((p) => (p?.id === id && p.mode === mode ? null : { id, mode }));
  const isOpen = (id: string, mode: Mode) => panel?.id === id && panel.mode === mode;

  return (
    <>
      {list.isError && <Notice kind="error">{t(reviewErrorKey(list.error))}</Notice>}
      {homes.isError && <Notice kind="error">{t(homeErrorKey(homes.error))}</Notice>}
      {handled.isError && <Notice kind="error">{apiErrorText(handled.error, t)}</Notice>}
      {loading && <p>{t('common.loading')}</p>}
      {!loading && !list.isError && !homes.isError && items.length + pairs.length === 0 && <EmptyState>{t('review.empty')}</EmptyState>}
      {items.length + pairs.length > 0 && (
        <div className="card rv-list">
          {pairs.map((m) => <PairRow key={m.id} pair={m} lang={lang} />)}
          {items.map((i) => (
            <article key={i.id} className="rv-item" data-testid="review-item" data-kind={i.kind}>
              <div className="rv-row">
                <div className="rv-main">
                  <div className="rv-title">
                    <Badge tone={KIND_TONE[i.kind]} compact>{t(`review.kinds.${i.kind}`)}</Badge>
                    <h2 className="rv-name" dir="auto">{titleOf(i)}</h2>
                    <span className="rv-ref">{i.household.refCode ? <Ltr>{i.household.refCode}</Ltr> : <span>({t('review.noRef')})</span>}</span>
                  </div>
                  <p className="rv-what">{itemText(i, t, lang)}</p>
                  {!!i.programMatches?.length && <p className="rv-meta">{t('review.aid.matches', { list: i.programMatches.map((m) => matchName(m, t, lang)).join(lang === 'ar' ? '، ' : ', ') })}</p>}
                  {i.person && i.kind !== 'application_needed' && <p className="rv-meta">{t('review.person')}: <span dir="auto">{nameOf(i.person, lang)}</span></p>}
                  {i.kind === 'message_problem' && <CallInfo item={i} countryId={countryId} records={records} lang={lang} />}
                  {i.zakat && <p className="rv-meta">{t('review.zakatNow')}: <ZakatStatus status={i.zakat.status} /></p>}
                  <Waiting since={i.createdAt} who={nameOf(i.assignee, lang)} />
                </div>
                <div className="rv-actions">
                  {isLate(i) && <Badge tone="danger" compact>{t('review.overdue')}</Badge>}
                  {i.kind === 'message_problem' && perms.includes('messages') && <Link className="rv-open" to="/messages?tab=attention">{t('review.openMessages')}</Link>}
                  {i.kind === 'reply' && perms.includes('beneficiaries') && <Link className="rv-open" to={`${record(i)}&tab=reach`}>{t('review.readReply')}</Link>}
                  {records && (
                    <Link className={i.kind === 'missing_documents' ? 'rv-open rv-open-main' : 'rv-open'} to={i.kind === 'message_problem' ? `${record(i)}&tab=reach` : record(i)}>
                      {t(i.kind === 'application' || i.kind === 'safeguarding_visit' || i.kind === 'program_suggestion' ? 'review.view' : i.kind === 'message_problem' ? 'review.call.contact' : 'review.openRecord')}
                    </Link>
                  )}
                  {i.kind === 'application' && isApprover && (
                    <>
                      <button type="button" className="primary compact" onClick={() => setPanel({ id: i.id, mode: 'approve' })}>{t('review.approve')}</button>
                      <button type="button" className="compact" onClick={() => setPanel({ id: i.id, mode: 'waiting_list' })}>{t('review.waitingList')}</button>
                      <button type="button" className="compact rv-deny" onClick={() => setPanel({ id: i.id, mode: 'deny' })}>{t('review.deny')}</button>
                    </>
                  )}
                  {i.kind === 'safeguarding_visit' && isApprover && <button type="button" className="primary compact" onClick={() => setPanel({ id: i.id, mode: 'visit' })}>{t('review.recordVisit')}</button>}
                  {i.kind === 'zakat_review' && perms.includes('zakat_review') && <button type="button" className="primary compact" onClick={() => setPanel({ id: i.id, mode: 'zakat' })}>{t('review.decideZakat')}</button>}
                  {((i.kind === 'message_problem' && perms.includes('messages')) || (i.kind === 'reply' && canAnswerReplies(perms))) && (
                    <button type="button" className={i.kind === 'message_problem' ? 'compact' : 'primary compact'} disabled={handled.isPending} onClick={() => handled.mutate({ id: i.id, kind: i.kind as 'message_problem' | 'reply' })}>{t('review.markHandled')}</button>
                  )}
                  {i.kind === 'message_problem' && canEdit && <button type="button" className="primary compact" onClick={() => setPanel({ id: i.id, mode: 'call' })}>{t('review.call.log')}</button>}
                  {i.kind === 'program_suggestion' && isApprover && <SuggestionActions item={i} countryId={countryId} canIntake={perms.includes('intake')} onDeny={() => setPanel({ id: i.id, mode: 'deny_suggestion' })} />}
                  {i.kind === 'application_needed' && perms.includes('intake') && <Link className="rv-open rv-open-main" to="/intake">{t('review.startApplication')}</Link>}
                  {i.kind === 'application_needed' && perms.includes('invitations') && (
                    <button type="button" className="compact" aria-expanded={isOpen(i.id, 'share')} onClick={() => toggle(i.id, 'share')}>{t(isOpen(i.id, 'share') ? 'review.closeShare' : 'review.shareApplication')}</button>
                  )}
                  {i.kind === 'application_needed' && canEdit && <ApplicationNeededDone item={i} countryId={countryId} />}
                  {(i.kind === 'application' || !!i.programMatches?.length) && (records || perms.includes('intake')) && <Link className="rv-open" to={fitPath(i.household.id, countryId)}>{t('programBacklog.fit')}</Link>}
                  {i.kind === 'outside_aid' && records && (
                    <button type="button" className="primary compact" aria-expanded={isOpen(i.id, 'aid')} onClick={() => toggle(i.id, 'aid')}>{t(isOpen(i.id, 'aid') ? 'review.aid.close' : 'review.aid.open')}</button>
                  )}
                  {i.kind === 'outside_aid' && canEdit && <AidReviewed item={i} countryId={countryId} label={t('review.aid.noChanges')} />}
                </div>
              </div>
              {panel?.id === i.id && (panel.mode === 'aid' ? <OutsideAidPanel item={i} countryId={countryId} canEdit={canEdit} lang={lang} /> : panel.mode === 'deny_suggestion' ? <DenySuggestionPanel item={i} countryId={countryId} onClose={close} /> : panel.mode === 'call' ? <LogCallPanel item={i} countryId={countryId} name={titleOf(i)} onClose={close} /> : panel.mode === 'share' ? <InvitePanel countryIds={[countryId]} onClose={close} /> : panel.mode === 'visit' ? <SafeguardingPanel item={i} countryId={countryId} onClose={close} /> : panel.mode === 'zakat' ? <ZakatPanel item={i} countryId={countryId} onClose={close} /> : <ApplicationPanel item={i} countryId={countryId} mode={panel.mode} onClose={close} />)}
            </article>
          ))}
        </div>
      )}
      {list.hasNextPage && <button type="button" className="neutral rv-more" disabled={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>{t('common.loadMore')}</button>}
    </>
  );
}

/** "Waiting 2 days · Amina R." */
function Waiting({ since, who }: { since: string; who: string }) {
  const { t } = useTranslation();
  return <p className="rv-meta">{t('review.waiting', { n: daysWaiting(since) })} · <span dir="auto">{who || t('review.unassigned')}</span></p>;
}

function PairRow({ pair: m, lang }: { pair: HomeMatch; lang: Lang }) {
  const { t } = useTranslation();
  const names = m.families.map((f) => nameOf({ nameAr: f.headNameAr, nameEn: f.headNameEn }, lang) || t('homeMatches.noName'));
  return (
    <article className="rv-item" data-testid="review-item" data-kind="same_home">
      <div className="rv-row">
        <div className="rv-main">
          <div className="rv-title">
            <Badge tone="success" compact>{t('review.kinds.same_home')}</Badge>
            <h2 className="rv-name" dir="auto">{t('review.pair', { a: names[0], b: names[1] })}</h2>
            <span className="rv-ref"><Ltr>{m.families.map((f) => f.refCode).filter(Boolean).join(' · ')}</Ltr></span>
          </div>
          <p className="rv-what">{m.reasons.map((r) => t(`homeMatches.reason.${r}`)).join(' · ')}</p>
          <Waiting since={m.createdAt} who={m.assignedTo ?? ''} />
        </div>
        <div className="rv-actions">
          {isOverdue(m.createdAt) && <Badge tone="danger" compact>{t('review.overdue')}</Badge>}
          <Link className="rv-open rv-open-main" to="/home-matches">{t('review.compare')}</Link>
        </div>
      </div>
    </article>
  );
}
