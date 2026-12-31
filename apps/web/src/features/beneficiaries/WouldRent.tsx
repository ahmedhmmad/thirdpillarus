import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../../api/client';
import { apiErrorText } from '../../api/error-text';
import { Notice } from '../../ui/Field';
import { PillGroup } from '../../ui/PillGroup';
import type { Household } from './types';

/** A displaced family's living situation and whether it would rent a home: housing programs read the answer. Needs `records_edit` to change. */
export function WouldRent({ household, countryId, canEdit, onChanged }: { household: Household; countryId: string; canEdit: boolean; onChanged: () => void }) {
  const { t } = useTranslation();
  const saved = household.housing?.wouldRent;
  const [answer, setAnswer] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: (wouldRent: boolean) => api(`/api/households/${household.id}/would-rent`, { method: 'PATCH', headers: { 'x-country-id': countryId }, json: { wouldRent } }),
    onSuccess: () => { setAnswer(null); onChanged(); },
  });
  if (household.housing?.type !== 'displaced') return null;
  const said = saved === undefined ? '' : saved ? 'yes' : 'no';
  return (
    <section className="card" aria-labelledby="hh-housing">
      <h2 id="hh-housing">{t('beneficiaries.housing.title')}</h2>
      <p>{t('intake.housing.displaced')}</p>
      {answer === null ? (
        <>
          <p>{t('intake.address.wouldRent')} <strong>{said ? t(`intake.tri.${said}`) : t('beneficiaries.housing.notAsked')}</strong></p>
          {canEdit && <div className="hh-actions"><button type="button" className="neutral compact" onClick={() => setAnswer(said)}>{t('beneficiaries.housing.change')}</button></div>}
        </>
      ) : (
        <>
          <PillGroup name="hh-would-rent" legend={t('intake.address.wouldRent')} value={answer} onChange={setAnswer} options={[['yes', t('intake.tri.yes')], ['no', t('intake.tri.no')]]} />
          <div className="hh-actions">
            <button type="button" className="primary compact" disabled={answer === '' || save.isPending} onClick={() => save.mutate(answer === 'yes')}>{t('common.save')}</button>
            <button type="button" className="neutral compact" onClick={() => { setAnswer(null); save.reset(); }}>{t('common.cancel')}</button>
          </div>
        </>
      )}
      <p className="hh-muted">{t('beneficiaries.housing.note')}</p>
      {save.isError && <Notice kind="error">{apiErrorText(save.error, t)}</Notice>}
    </section>
  );
}
