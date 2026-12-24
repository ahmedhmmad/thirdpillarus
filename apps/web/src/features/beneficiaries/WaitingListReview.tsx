import { useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '../../api/client';
import { Notice } from '../../ui/Field';
import { reviewErrorKey } from '../review/review-model';

/** A family on the waiting list: who can review it again, and for an approver the button that puts its application back in Needs review. */
export function WaitingListReview({ householdId, countryId, canApprove }: { householdId: string; countryId: string; canApprove: boolean }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const key = useRef(crypto.randomUUID()).current;
  const m = useMutation({
    mutationFn: () => api(`/api/households/${encodeURIComponent(householdId)}/application/reopen`, { method: 'POST', headers: { 'x-country-id': countryId, 'Idempotency-Key': key } }),
    onSuccess: () => {
      for (const queryKey of [['household', householdId], ['households'], ['review'], ['program-fit', householdId]]) void qc.invalidateQueries({ queryKey });
      // the profile can be open for another country than the workspace's
      navigate(`/review?kind=application&country=${countryId}`);
    },
  });
  return (
    <section className="card" aria-label={t('beneficiaries.statuses.waiting_list')}>
      <p className="hh-waiting">{t('review.waitingFamily.text')}</p>
      {canApprove && (
        <>
          <p className="hh-muted">{t('review.waitingFamily.help')}</p>
          {m.isError && <Notice kind="error">{t(reviewErrorKey(m.error))}</Notice>}
          <div className="hh-actions"><button type="button" className="primary" disabled={m.isPending} onClick={() => m.mutate()}>{t('review.waitingFamily.again')}</button></div>
        </>
      )}
    </section>
  );
}
