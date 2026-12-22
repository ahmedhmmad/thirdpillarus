import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { NOT_NOW_REASONS } from '@bms/shared';
import { api } from '../../api/client';
import { useCountries } from '../../api/hooks';
import { Field, Notice } from '../../ui/Field';
import type { Lang } from '../../i18n/format';
import { OutsideAid } from '../beneficiaries/OutsideAid';
import { PanelForm, type QueueItem } from './DecisionPanel';
import { denyBody, keyFor, reviewErrorKey } from './review-model';

/** One POST on a review item: one Idempotency-Key per distinct body, and the queue and its counts are read again after it. */
export function useItemPost(countryId: string, itemId: string, path: string, onDone?: () => void) {
  const qc = useQueryClient();
  const key = useRef(keyFor()).current;
  return useMutation({
    mutationFn: (body: object) => api(`/api/review/${itemId}/${path}`, { method: 'POST', json: body, headers: { 'x-country-id': countryId, 'Idempotency-Key': key(body) } }),
    onSuccess: async () => { await qc.invalidateQueries({ queryKey: ['review'] }); onDone?.(); },
  });
}

/** "Reviewed · no changes": closes the item; the next review is due in 12 months. */
export function AidReviewed({ item, countryId, label }: { item: QueueItem; countryId: string; label: string }) {
  const { t } = useTranslation();
  const m = useItemPost(countryId, item.id, 'outside-aid');
  return (
    <>
      {m.isError && <Notice kind="error">{t(reviewErrorKey(m.error))}</Notice>}
      <button type="button" className="compact" disabled={m.isPending} onClick={() => m.mutate({})}>{label}</button>
    </>
  );
}

/** "Open outside aid": the profile's own list and form inside the row, so nobody leaves the queue to update an entry. */
export function OutsideAidPanel({ item, countryId, canEdit, lang }: { item: QueueItem; countryId: string; canEdit: boolean; lang: Lang }) {
  const { t } = useTranslation();
  const currency = useCountries().data?.items.find((c) => c.id === countryId)?.currency ?? 'USD';
  return (
    <div className="rv-aid" id={`panel-${item.id}`}>
      <OutsideAid householdId={item.household.id} countryId={countryId} currency={currency} canEdit={canEdit} lang={lang} />
      {canEdit && (
        <div className="rv-aid-end">
          <p className="rv-help">{t('review.aid.completeHelp')}</p>
          <AidReviewed item={item} countryId={countryId} label={t('review.aid.complete')} />
        </div>
      )}
    </div>
  );
}

/**
 * Approve and Waiting list in one click, Deny with a reason. A program that asks for children or cash details goes to Program fit
 * first; an approver without intake reads who fills them in.
 */
export function SuggestionActions({ item, countryId, canIntake, onDeny }: { item: QueueItem; countryId: string; canIntake: boolean; onDeny: () => void }) {
  const { t } = useTranslation();
  const m = useItemPost(countryId, item.id, 'suggestion');
  const needsDetails = !!item.program?.extras && !item.program.ready;
  return (
    <>
      {m.isError && <Notice kind="error">{t(reviewErrorKey(m.error))}</Notice>}
      {!needsDetails && <button type="button" className="primary compact" disabled={m.isPending} onClick={() => m.mutate({ decision: 'approve' })}>{t('review.approve')}</button>}
      {needsDetails && (canIntake
        ? <Link className="rv-open rv-open-main" to={`/intake/program-fit/${encodeURIComponent(item.household.id)}`}>{t('review.approve')}</Link>
        : <span className="rv-meta">{t('review.suggestionNeedsIntake')}</span>)}
      <button type="button" className="compact" disabled={m.isPending} onClick={() => m.mutate({ decision: 'waiting_list' })}>{t('review.waitingList')}</button>
      <button type="button" className="compact rv-deny" disabled={m.isPending} onClick={onDeny}>{t('review.deny')}</button>
    </>
  );
}

/** Denying a suggestion: the reasons of program fit's "Not now". */
export function DenySuggestionPanel({ item, countryId, onClose }: { item: QueueItem; countryId: string; onClose: () => void }) {
  const { t } = useTranslation();
  const [reason, setReason] = useState('');
  const [comment, setComment] = useState('');
  const body = denyBody(reason, comment);
  const m = useItemPost(countryId, item.id, 'suggestion', onClose);
  return (
    <PanelForm id={`panel-${item.id}`} title={t('review.deny')} confirm={t('review.confirmDeny')} body={body} mutation={{ ...m, mutate: () => m.mutate(body!) }} onClose={onClose} mode="deny">
      <Field id={`reason-${item.id}`} label={t('review.denyReason')}>
        {(id) => (
          <select id={id} value={reason} onChange={(e) => setReason(e.target.value)}>
            <option value="">{t('review.chooseOne')}</option>
            {NOT_NOW_REASONS.map((r) => <option key={r} value={r}>{t(`programFit.reasons.${r}`)}</option>)}
          </select>
        )}
      </Field>
      <Field id={`comment-${item.id}`} label={t(reason === 'other' ? 'review.commentRequired' : 'review.comment')}>
        {(id) => <textarea id={id} dir="auto" rows={3} maxLength={2000} value={comment} onChange={(e) => setComment(e.target.value)} />}
      </Field>
    </PanelForm>
  );
}

export function ApplicationNeededDone({ item, countryId }: { item: QueueItem; countryId: string }) {
  const { t } = useTranslation();
  const m = useItemPost(countryId, item.id, 'application-needed/done');
  return (
    <>
      {m.isError && <Notice kind="error">{t(reviewErrorKey(m.error))}</Notice>}
      <button type="button" className="compact" disabled={m.isPending} onClick={() => m.mutate({})}>{t('review.applicationDone')}</button>
    </>
  );
}
