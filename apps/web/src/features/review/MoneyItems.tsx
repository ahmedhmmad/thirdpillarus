import { useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Money } from '@bms/shared';
import { api } from '../../api/client';
import type { Page } from '../../api/hooks';
import { formatDay, formatMoney, type Lang } from '../../i18n/format';
import { Badge } from '../../ui/Badge';
import { EmptyState } from '../../ui/EmptyState';
import { Field, Notice } from '../../ui/Field';
import { NoNames } from '../../ui/NoNames';
import { Ltr } from '../../ui/Ltr';
import { newIdempotencyKey } from '../assistance/log-model';
import { nameOf } from '../beneficiaries/types';
import { isolate } from '../distributions/detail-model';
import {
  approvalSides, approvedByYou, canDecide, canSeeDistributions, duplicateFirst, heldActions, heldBody, heldErrorText, heldNote, moneyErrorText, moneyListErrorText, mustBeReversed, reasonCodes, resolvableFlag, resolveBody,
  RESOLVE_REASON_MIN, type EventFlag, type FlaggedEvent, type HeldDecision, type ReversalItem,
} from './review-model';

/**
 * The Money tab of Needs review: flagged assistance events (Resolve with a reason; a missing rate clears itself; a handover
 * paid from held zakat without internet is decided by a Country Manager, then by Finance) and open reversal requests (Approve / Reject, with the approvals each needs and who gave them). Two lists, two API calls.
 */
export function MoneyItems({ countryId, userId, perms, lang }: { countryId: string; userId: string | undefined; perms: readonly string[]; lang: Lang }) {
  const { t } = useTranslation();
  return (
    <>
      <p className="rv-intro">{t('review.money.intro')}</p>
      <FlaggedList countryId={countryId} userId={userId} perms={perms} lang={lang} />
      <ReversalList countryId={countryId} userId={userId} perms={perms} lang={lang} />
    </>
  );
}

interface ListProps { countryId: string; userId: string | undefined; perms: readonly string[]; lang: Lang }

function useMoneyList<T>(countryId: string, which: 'flagged' | 'reversals', path: string) {
  const q = useInfiniteQuery({
    queryKey: ['review-money', countryId, which],
    initialPageParam: '',
    queryFn: ({ pageParam }) => api<Page<T>>(pageParam ? `${path}${path.includes('?') ? '&' : '?'}cursor=${encodeURIComponent(pageParam)}` : path, { headers: { 'x-country-id': countryId } }),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    retry: false,
  });
  return { q, items: q.data?.pages.flatMap((p) => p.items) ?? [] };
}

function ListFooter({ q }: { q: ReturnType<typeof useMoneyList>['q'] }) {
  const { t } = useTranslation();
  const err = q.isError ? moneyListErrorText(q.error) : null;
  return (
    <>
      {err && (
        <Notice kind="error">
          {t(err.key, err.vars)} <button type="button" className="quiet" onClick={() => void q.refetch()}>{t('history.reload')}</button>
        </Notice>
      )}
      {q.hasNextPage && <button type="button" className="neutral rv-more" disabled={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>{t('common.loadMore')}</button>}
    </>
  );
}

const typeLabel = (t: (k: string) => string, e: Pick<FlaggedEvent, 'type' | 'typeOther'>) => (e.type === 'other' && e.typeOther ? e.typeOther : t(`assistance.types.${e.type}`));

function FlaggedList({ countryId, userId, perms, lang }: ListProps) {
  const { t } = useTranslation();
  const { q, items } = useMoneyList<FlaggedEvent>(countryId, 'flagged', '/api/money/flagged');
  return (
    <section className="rv-money" aria-labelledby="rv-flagged-h" data-testid="money-flagged">
      <h2 id="rv-flagged-h" className="rv-section">{t('review.money.flaggedTitle')}</h2>
      {q.isPending && !q.isError && <p>{t('common.loading')}</p>}
      {q.data && items.length === 0 && <EmptyState>{t('review.money.emptyFlagged')}</EmptyState>}
      {items.map((e) => <FlaggedCard key={e.id} e={e} countryId={countryId} userId={userId} perms={perms} lang={lang} label={typeLabel(t, e)} />)}
      <ListFooter q={q} />
    </section>
  );
}

function FlaggedCard({ e, countryId, userId, perms, lang, label }: { e: FlaggedEvent; countryId: string; userId: string | undefined; perms: readonly string[]; lang: Lang; label: string }) {
  const { t } = useTranslation();
  const manager = perms.includes('approve_overrides');
  const [open, setOpen] = useState<EventFlag | HeldDecision | null>(null);
  const own = userId !== undefined && e.createdBy === userId;
  const actions = heldActions(e, perms, userId);
  const note = heldNote(e, perms, userId);
  const resolvable = e.flags.filter((f) => resolvableFlag(f, e));
  const reasons = [...new Set(reasonCodes(e).map((r) => t(`review.money.reason.${r}`, { defaultValue: t('review.money.reason.other') })))];
  const action = actions.find((a) => a === open);
  const flag = resolvable.find((f) => f === open);
  return (
    <article className="card rv-item" data-testid="money-flagged-item">
      <div className="rv-row">
        <div className="rv-main">
          <div className="rv-title">
            {e.flags.map((f) => <Badge key={f} tone="warn" compact>{t(`history.flag.${f}`)}</Badge>)}
            <h3 className="rv-name" dir="auto">{nameOf(e.person, lang)}</h3>
            {e.householdRefCode && <span className="rv-ref"><Ltr>{e.householdRefCode}</Ltr></span>}
          </div>
          <p className="rv-meta" dir="auto">
            {label} · {formatDay(e.eventDate, lang)} · <span className="rv-amount">{formatMoney(Money.parse(e.amount, e.currency), lang)}</span>
          </p>
          <p className="rv-meta" dir="auto">{t('review.money.program')}: {lang === 'ar' ? e.program.nameAr : e.program.nameEn}</p>
          {e.flags.includes('pending_rate') && <p className="rv-meta" data-testid="waiting-rate">{t('review.money.pendingRate', { currency: e.currency })}</p>}
          {e.flags.includes('needs_review') && reasons.length > 0 && <p className="rv-meta" data-testid="review-reasons">{t('review.money.why', { reasons: reasons.join(' · ') })}</p>}
          {e.flags.includes('needs_review') && mustBeReversed(e) && <p className="rv-meta" data-testid="must-reverse">{t('review.money.err.zakatNeedsEligibility')}</p>}
          {e.heldState && <p className="rv-meta" data-testid="held-state">{t(`review.money.trust.${e.heldState}`)}</p>}
          {e.approvedBy && (
            <p className="rv-meta" data-testid="held-approved-by">
              {t('review.money.trust.approvedBy', { name: isolate(nameOf(e.approvedBy, lang) || t('review.money.role.country_manager')), reason: isolate(e.approvedBy.reason) })}
            </p>
          )}
          {note && (
            <p className="rv-meta" data-testid="held-note">
              {t(note.key, note.vars)}
              {duplicateFirst(e) && canSeeDistributions(perms) && <> <Link to="/review?view=distributions">{t('review.money.trust.duplicateLink')}</Link></>}
            </p>
          )}
          {!manager && resolvable.length > 0 && <p className="rv-meta">{t('review.money.managerOnly')}</p>}
          {manager && own && resolvable.length > 0 && <p className="rv-meta" data-testid="own-event">{t('review.money.ownEvent')}</p>}
        </div>
        {actions.length > 0 && (
          <div className="rv-actions">
            {actions.map((a) => (
              <button key={a} type="button" className={HELD_BUTTON[a]} aria-expanded={open === a} onClick={() => setOpen(open === a ? null : a)}>{t(`review.money.trust.${a}.button`)}</button>
            ))}
          </div>
        )}
        {manager && !own && resolvable.length > 0 && (
          <div className="rv-actions">
            {resolvable.map((f) => (
              <button key={f} type="button" className="primary compact" aria-expanded={open === f} onClick={() => setOpen(open === f ? null : f)}>
                {e.flags.length > 1 ? `${t('review.money.resolve')}: ${t(`history.flag.${f}`)}` : t('review.money.resolve')}
              </button>
            ))}
          </div>
        )}
      </div>
      {action && (
        <ReasonPanel key={action} eventId={e.id} countryId={countryId} path="held-review" mode={action === 'reject' ? 'deny' : 'approve'} body={(reason) => heldBody(action, reason)}
          title={t(`review.money.trust.${action}.title`)} label={t(`review.money.trust.${action}.reason`)} confirm={t(`review.money.trust.${action}.confirm`)}
          help={t(action === 'reject' && !manager ? 'review.money.trust.reject.helpFinance' : `review.money.trust.${action}.help`)}
          failureText={(err) => heldErrorText(err, t)} onClose={() => setOpen(null)} />
      )}
      {flag && (
        <ReasonPanel key={flag} eventId={e.id} countryId={countryId} path="resolve" body={(reason) => resolveBody(flag, reason)}
          title={t('review.money.resolveTitle', { flag: t(`history.flag.${flag}`) })} label={t('review.money.reasonLabel')} confirm={t('review.money.confirmResolve')}
          failureText={(err) => { const x = moneyErrorText(err, 'resolve'); return t(x.key, x.vars); }} onClose={() => setOpen(null)} />
      )}
    </article>
  );
}

const HELD_BUTTON: Record<HeldDecision, string> = { approve: 'primary compact', post: 'primary compact', move_to_sadaqah: 'neutral compact', reject: 'compact rv-deny' };

/** One decision on an aid event with its written reason: what will happen, the reason, and the refusal in words. The input stays when it fails. */
function ReasonPanel({ eventId, countryId, path, mode, body: toBody, title, help, label, confirm, failureText, onClose }: {
  eventId: string; countryId: string; path: 'resolve' | 'held-review'; mode?: 'approve' | 'deny'; body: (reason: string) => object | null;
  title: string; help?: string; label: string; confirm: string; failureText: (e: unknown) => string; onClose: () => void;
}) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const key = useRef(newIdempotencyKey());
  const [reason, setReason] = useState('');
  const [short, setShort] = useState(false);
  const body = toBody(reason);
  const m = useMutation({
    mutationFn: (b: object) => api(`/api/assistance-events/${eventId}/${path}`, { method: 'POST', headers: { 'x-country-id': countryId, 'Idempotency-Key': key.current }, json: b }),
    onSuccess: async () => {
      key.current = newIdempotencyKey();
      // both lists: a payment that Finance rejects opens a reversal request
      await qc.invalidateQueries({ queryKey: ['review-money', countryId] });
      onClose();
    },
  });
  const submit = (ev: FormEvent) => {
    ev.preventDefault();
    if (!body) { setShort(true); return; }
    setShort(false);
    if (!m.isPending) m.mutate(body);
  };
  const id = `rv-res-${eventId}`;
  return (
    <form className="tile rv-panel" data-mode={mode} noValidate aria-label={title} onSubmit={submit}>
      <h3>{title}</h3>
      {help && <p className="rv-help">{help}</p>}
      <Field id={id} label={label} error={short ? t('review.money.reasonShort') : undefined}>
        {(fid, a11y) => <><textarea id={fid} dir="auto" rows={3} value={reason} maxLength={1000} onChange={(ev) => {key.current = newIdempotencyKey(); setReason(ev.target.value);}} {...a11y} /><NoNames /></>}
      </Field>
      <p className="rv-help">{t('review.money.reasonHelp', { n: RESOLVE_REASON_MIN })}</p>
      {m.isError && <Notice kind="error">{failureText(m.error)}</Notice>}
      <div className="rv-panel-actions">
        <button type="submit" className="primary" disabled={m.isPending}>{m.isPending ? t('review.money.working') : confirm}</button>
        <button type="button" className="neutral" onClick={onClose}>{t('review.money.cancel')}</button>
      </div>
    </form>
  );
}

function ReversalList({ countryId, userId, perms, lang }: ListProps) {
  const { t } = useTranslation();
  const { q, items } = useMoneyList<ReversalItem>(countryId, 'reversals', '/api/reversals?status=open');
  return (
    <section className="rv-money" aria-labelledby="rv-reversals-h" data-testid="money-reversals">
      <h2 id="rv-reversals-h" className="rv-section">{t('review.money.reversalsTitle')}</h2>
      {q.isPending && !q.isError && <p>{t('common.loading')}</p>}
      {q.data && items.length === 0 && <EmptyState>{t('review.money.emptyReversals')}</EmptyState>}
      {items.map((r) => <ReversalCard key={r.id} r={r} countryId={countryId} userId={userId} perms={perms} lang={lang} />)}
      <ListFooter q={q} />
    </section>
  );
}

function ReversalCard({ r, countryId, userId, perms, lang }: { r: ReversalItem; countryId: string; userId: string | undefined; perms: readonly string[]; lang: Lang }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const keys = useRef({ approve: newIdempotencyKey(), reject: newIdempotencyKey() });
  const [rejecting, setRejecting] = useState(false);
  const [comment, setComment] = useState('');
  const [shortComment, setShortComment] = useState(false);
  const decide = useMutation({
    mutationFn: (b: { decision: 'approve' | 'reject'; comment?: string }) =>
      api(`/api/reversals/${r.id}/decision`, { method: 'POST', headers: { 'x-country-id': countryId, 'Idempotency-Key': keys.current[b.decision] }, json: b }),
    onSuccess: async (_d, b) => {
      keys.current[b.decision] = newIdempotencyKey();
      setRejecting(false);
      await qc.invalidateQueries({ queryKey: ['review-money', countryId, 'reversals'] });
    },
  });
  const sides = approvalSides(r, userId);
  const both = r.needs.length > 1;
  const needsKey = both ? 'both' : r.needs[0] === 'finance' ? 'finance' : 'manager';
  const decidable = canDecide(r, userId, perms);
  const missing = r.waitingFor[0];
  const mineSide = approvedByYou(r, userId);
  const failure = decide.isError ? moneyErrorText(decide.error, 'decide') : null;
  const o = r.original;
  const kindLabel = t(`review.money.kind.${o.kind}`, { defaultValue: o.kind });
  const submitReject = (ev: FormEvent) => {
    ev.preventDefault();
    if (!comment.trim()) { setShortComment(true); return; }
    setShortComment(false);
    if (!decide.isPending) decide.mutate({ decision: 'reject', comment: comment.trim() });
  };
  const id = `rv-rev-${r.id}`;
  return (
    <article className="card rv-item" data-testid="money-reversal-item">
      <div className="rv-row">
        <div className="rv-main">
          <div className="rv-title">
            <Badge tone="info" compact>{kindLabel}</Badge>
            <h3 className="rv-name" dir="auto">{nameOf(o.person, lang)}</h3>
            {o.person.householdRefCode && <span className="rv-ref"><Ltr>{o.person.householdRefCode}</Ltr></span>}
          </div>
          <p className="rv-meta" dir="auto">{formatDay(o.date, lang)} · <span className="rv-amount">{formatMoney(Money.parse(o.amount, o.currency), lang)}</span></p>
          <p className="rv-meta" dir="auto">{t('review.money.reasonGiven')}: {r.reason}</p>
          <p className="rv-meta">{r.requestedBy === userId ? t('review.money.requestedByYou') : t('review.money.requestedOn', { date: formatDay(r.createdAt, lang) })}</p>
          <div className="rv-needs" data-testid="reversal-approvals">
            <p className="rv-meta rv-needs-title">{t('review.money.approvalsTitle')}: {t('review.money.needs', { needs: needsKey })}</p>
            <ul className="chips" aria-label={t('review.money.approvalsTitle')}>
              {sides.map((s) => (
                <li key={s.role}>
                  <Badge tone={s.state === 'waiting' ? 'warn' : 'solid'} compact>{t(`review.money.role.${s.role}`)}: {t(`review.money.state.${s.state}`)}</Badge>
                </li>
              ))}
            </ul>
            {missing && <p className="rv-meta" data-testid="waiting-for">{t('review.money.waitingFor', { role: missing })}</p>}
            {missing && mineSide && <p className="rv-meta" data-testid="approved-by-you">{t('review.money.alreadyApproved', { approved: mineSide, missing })}</p>}
            {missing && !mineSide && !decidable && <p className="rv-meta">{t('review.money.cannotDecide', { role: missing })}</p>}
          </div>
        </div>
        {decidable && (
          <div className="rv-actions">
            <button type="button" className="primary compact" disabled={decide.isPending} onClick={() => decide.mutate({ decision: 'approve' })}>{t('review.money.approve')}</button>
            <button type="button" className="compact rv-deny" aria-expanded={rejecting} onClick={() => setRejecting(!rejecting)}>{t('review.money.reject')}</button>
          </div>
        )}
      </div>
      {failure && <Notice kind="error">{t(failure.key, failure.vars)}</Notice>}
      {rejecting && (
        <form className="tile rv-panel" data-mode="deny" noValidate aria-label={t('review.money.rejectTitle')} onSubmit={submitReject}>
          <h3>{t('review.money.rejectTitle')}</h3>
          <Field id={id} label={t('review.money.rejectComment')} error={shortComment ? t('review.money.rejectHelp') : undefined}>
            {(fid, a11y) => <><textarea id={fid} dir="auto" rows={3} value={comment} onChange={(ev) => setComment(ev.target.value)} {...a11y} /><NoNames /></>}
          </Field>
          <p className="rv-help">{t('review.money.rejectHelp')}</p>
          <div className="rv-panel-actions">
            <button type="submit" className="primary" disabled={decide.isPending}>{decide.isPending ? t('review.money.working') : t('review.money.confirmReject')}</button>
            <button type="button" className="neutral" onClick={() => setRejecting(false)}>{t('review.money.cancel')}</button>
          </div>
        </form>
      )}
    </article>
  );
}
