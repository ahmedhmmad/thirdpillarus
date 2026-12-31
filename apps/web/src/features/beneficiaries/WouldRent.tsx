import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { choiceLabel, INTAKE_QUESTION, type WouldRentInput } from '@bms/shared';
import { api } from '../../api/client';
import { apiErrorText } from '../../api/error-text';
import { Notice } from '../../ui/Field';
import { PillGroup } from '../../ui/PillGroup';
import type { Household } from './types';

/** The registration form's "would you rent?" of a displaced family, where staff can change the answer: housing programs read the answer. Needs `records_edit` to change. */
export function WouldRent({ household, countryId, canEdit, onChanged }: { household: Household; countryId: string; canEdit: boolean; onChanged: () => void }) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language === 'ar' ? 'ar' : 'en';
  const question = INTAKE_QUESTION.get('wouldRent')!.label[lang];
  const said = String(household.housing?.answers?.wouldRent ?? '');
  const [answer, setAnswer] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: (wouldRent: string) => api(`/api/households/${household.id}/would-rent`, { method: 'PATCH', headers: { 'x-country-id': countryId }, json: { wouldRent } as WouldRentInput }),
    onSuccess: () => { setAnswer(null); onChanged(); },
  });
  if (household.housing?.type !== 'displaced') return null;
  return (
    <section className="card" aria-labelledby="hh-housing">
      <h2 id="hh-housing">{t('beneficiaries.housing.title')}</h2>
      <p>{t('intake.housing.displaced')}</p>
      {answer === null ? (
        <>
          <p>{question} <strong>{said ? choiceLabel('wouldRent', said, lang) : t('beneficiaries.housing.notAsked')}</strong></p>
          {canEdit && <div className="hh-actions"><button type="button" className="neutral compact" onClick={() => setAnswer(said)}>{t('beneficiaries.housing.change')}</button></div>}
        </>
      ) : (
        <>
          <PillGroup name="hh-would-rent" legend={question} value={answer} onChange={setAnswer} options={(['yes', 'no', 'unsure'] as const).map((v) => [v, choiceLabel('wouldRent', v, lang)])} />
          <div className="hh-actions">
            <button type="button" className="primary compact" disabled={answer === '' || save.isPending} onClick={() => save.mutate(answer)}>{t('common.save')}</button>
            <button type="button" className="neutral compact" onClick={() => { setAnswer(null); save.reset(); }}>{t('common.cancel')}</button>
          </div>
        </>
      )}
      <p className="hh-muted">{t('beneficiaries.housing.note')}</p>
      {save.isError && <Notice kind="error">{apiErrorText(save.error, t)}</Notice>}
    </section>
  );
}
