import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { NOT_NOW_REASONS } from '@bms/shared';
import { api } from '../../api/client';
import { useCountries } from '../../api/hooks';
import { Field, Notice } from '../../ui/Field';
import { IconCalendar, IconPin } from '../../ui/icons';
import { TextInput } from '../../ui/inputs';
import { Ltr } from '../../ui/Ltr';
import { PillGroup } from '../../ui/PillGroup';
import { formatDay, localeFor, type Lang } from '../../i18n/format';
import { nameOf } from '../beneficiaries/types';
import { OutsideAid } from '../beneficiaries/OutsideAid';
import { PanelForm, type QueueItem } from './DecisionPanel';
import { PlacesFull } from './PlacesFull';
import { daysAgoText, denyBody, keyFor, reviewErrorKey } from './review-model';

const weekday = (iso: string, lang: Lang): string => new Intl.DateTimeFormat(lang === 'ar' ? localeFor(lang) : 'en-GB', { weekday: lang === 'ar' ? 'long' : 'short', timeZone: 'UTC' }).format(new Date(iso));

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
      {item.program && <PlacesFull programIds={[item.program.id]} countryId={countryId} />}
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

/** What to tell the family on the call: their next distribution, and the calls made so far. */
export function CallInfo({ item, countryId, records, lang }: { item: QueueItem; countryId: string; records: boolean; lang: Lang }) {
  const { t } = useTranslation();
  const timeZone = useCountries().data?.items.find((c) => c.id === countryId)?.timeZone;
  const d = item.nextDistribution;
  const time = d?.startTime ? [d.startTime, d.endTime].filter(Boolean).join('–') : '';
  return (
    <>
      {records && (
        <div className="rv-next" role="group" aria-label={t('review.call.next')}>
          {d ? (
            <>
              <span className="rv-next-title">{t('review.call.next')} · <bdi>{d.title}</bdi></span>
              <span className="rv-next-line"><IconCalendar /><strong>{weekday(d.date, lang)} {formatDay(d.date, lang)}{time && <> · <Ltr>{time}</Ltr></>}</strong></span>
              <span className="rv-next-line"><IconPin /><span><strong dir="auto">{d.place}</strong><span className="rv-next-address" dir="auto">{d.address}</span></span></span>
              <span className="rv-meta">{t('review.call.bring')}{d.lateUntil && ` · ${t('review.call.late', { date: formatDay(d.lateUntil, lang) })}`}</span>
            </>
          ) : <span>{t('review.call.none')}</span>}
        </div>
      )}
      {!!item.calls?.length && (
        <ul className="rv-calls" aria-label={t('review.call.attempts')}>
          {item.calls.map((c) => (
            <li key={c.id}>
              {t(c.reached ? 'review.call.reached' : 'review.call.notReached')} · {daysAgoText(c.at, lang, timeZone)}
              {nameOf(c.by, lang) && <> · <bdi>{nameOf(c.by, lang)}</bdi></>}
              {c.note && <> · <bdi>{c.note}</bdi></>}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

/** Reached closes the item; Not reached keeps it in the queue with the attempt listed. */
export function LogCallPanel({ item, countryId, name, onClose }: { item: QueueItem; countryId: string; name: string; onClose: () => void }) {
  const { t } = useTranslation();
  const [reached, setReached] = useState('');
  const [note, setNote] = useState('');
  const body = reached ? { reached: reached === 'yes', ...(note.trim() ? { note: note.trim() } : {}) } : null;
  const m = useItemPost(countryId, item.id, 'calls', onClose);
  return (
    <PanelForm id={`panel-${item.id}`} title={t('review.call.title', { name })} confirm={t('review.call.save')} body={body} mutation={{ ...m, mutate: () => m.mutate(body!) }} onClose={onClose} mode="waiting_list">
      <PillGroup name={`reached-${item.id}`} legend={t('review.call.outcome')} value={reached} options={[['yes', t('review.call.reached')], ['no', t('review.call.notReached')]]} onChange={setReached} />
      <Field id={`note-${item.id}`} label={t('review.call.note')}>{(id) => <TextInput id={id} maxLength={500} value={note} onValueChange={setNote} />}</Field>
    </PanelForm>
  );
}
