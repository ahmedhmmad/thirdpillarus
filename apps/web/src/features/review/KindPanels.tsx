import { useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '../../api/client';
import { useCountries } from '../../api/hooks';
import { Notice } from '../../ui/Field';
import type { Lang } from '../../i18n/format';
import { OutsideAid } from '../beneficiaries/OutsideAid';
import type { QueueItem } from './DecisionPanel';
import { keyFor, reviewErrorKey } from './review-model';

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
