import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { choiceLabel, EvacuationUpdateSchema, Money, type CurrencyCode } from '@bms/shared';
import { api } from '../../api/client';
import { apiErrorText } from '../../api/error-text';
import { formatDay, formatMoney, type Lang } from '../../i18n/format';
import { Badge } from '../../ui/Badge';
import { Notice } from '../../ui/Field';
import { DateText, Ltr } from '../../ui/Ltr';
import { PillGroup } from '../../ui/PillGroup';
import { TableWrap } from '../../ui/TableWrap';
import { issueKey } from '../intake/validate';
import { nameOf, type Household, type MedicalNeed } from './types';

/**
 * Rendered only when the API returned medicalNeeds (the caller holds `medical`). With `canEditEvacuation` (`medical` and `records_edit`)
 * each row has a small edit for the two evacuation answers only; saving re-checks the family's tags.
 */
export function Medical({ household, countryId, canEditEvacuation = false, onChanged }: { household: Household; countryId?: string; canEditEvacuation?: boolean; onChanged?: () => void }) {
  const { t, i18n } = useTranslation();
  const lang = (i18n.language === 'ar' ? 'ar' : 'en') as Lang;
  const needs = household.medicalNeeds ?? [];
  const [editing, setEditing] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  if (needs.length === 0) return <p className="empty">{t('beneficiaries.medical.none')}</p>;
  return (
    <div className="card">
      {saved && <Notice kind="ok">{t('beneficiaries.medical.evacuationSaved')}</Notice>}
      <TableWrap>
        <table className="table">
          <thead>
            <tr>
              <th>{t('beneficiaries.docs.person')}</th><th>{t('beneficiaries.medical.conditions')}</th><th>{t('beneficiaries.medical.diagnosis')}</th>
              <th>{t('beneficiaries.medical.treatment')}</th><th>{t('intake.medical.urgency')}</th><th>{t('beneficiaries.medical.evacuated')}</th><th className="num">{t('beneficiaries.medical.cost')}</th>
            </tr>
          </thead>
          <tbody>
            {needs.map((n) => {
              const who = nameOf(household.members.find((m) => m.id === n.personId), lang);
              return (
                <tr key={n.id}>
                  <td dir="auto" className="hh-name">{who}</td>
                  <td dir="auto">{n.conditions.map((c) => choiceLabel('conditions', c, lang)).join(lang === 'ar' ? '، ' : ', ')}{n.mobility && n.mobility !== 'none' ? ` · ${choiceLabel('mobility', n.mobility, lang)}` : ''}</td>
                  <td dir="auto">{n.diagnosis}</td>
                  <td dir="auto">{[n.treatment && choiceLabel('treatment', n.treatment, lang), n.details?.medication, n.details?.doctor].filter(Boolean).join(' · ')}</td>
                  <td>{n.urgency ? t(`intake.medical.urgencies.${n.urgency}`, { defaultValue: t('beneficiaries.other') }) : ''}</td>
                  <td>
                    {n.evacuated
                      ? (n.evacuatedOn ? <DateText>{formatDay(n.evacuatedOn, lang)}</DateText> : <Badge tone="warn" compact>{t('beneficiaries.medical.evacuationMissing')}</Badge>)
                      : t('common.no')}
                    {n.evacuated && !n.evacuatedOn && <span className="hh-muted hh-evac-missing"> {t('beneficiaries.medical.evacuationMissingHint')}</span>}
                    {canEditEvacuation && countryId && (
                      editing === n.id
                        ? <EvacuationEdit need={n} who={who} countryId={countryId} onCancel={() => setEditing(null)} onSaved={() => { setEditing(null); setSaved(true); onChanged?.(); }} />
                        : <div><button type="button" className="neutral compact" aria-label={t('beneficiaries.medical.editEvacuationFor', { name: who })} onClick={() => { setSaved(false); setEditing(n.id); }}>{t('beneficiaries.medical.editEvacuation')}</button></div>
                    )}
                  </td>
                  <td className="num">{n.monthlyCost ? <Ltr>{formatMoney(Money.fromMinor(BigInt(n.monthlyCost.minor), n.monthlyCost.currency as CurrencyCode), lang)}</Ltr> : ''}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </TableWrap>
    </div>
  );
}

function EvacuationEdit({ need, who, countryId, onCancel, onSaved }: { need: MedicalNeed; who: string; countryId: string; onCancel: () => void; onSaved: () => void }) {
  const { t } = useTranslation();
  const [answer, setAnswer] = useState<'' | 'yes' | 'no'>(need.evacuated ? 'yes' : 'no');
  const [date, setDate] = useState(need.evacuatedOn ?? '');
  const [problem, setProblem] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: (json: { evacuated: boolean; evacuatedOn?: string }) => api(`/api/persons/${need.personId}/evacuation`, { method: 'PATCH', json, headers: { 'x-country-id': countryId } }),
    onSuccess: onSaved,
    onError: (e) => setProblem(apiErrorText(e, t)),
  });
  const submit = () => {
    const body = { evacuated: answer === 'yes', ...(answer === 'yes' && date ? { evacuatedOn: date } : {}) };
    const r = EvacuationUpdateSchema.safeParse(body);
    if (!r.success) { setProblem(t(issueKey(r.error.issues[0]!.path, r.error.issues[0]!.message))); return; }
    setProblem(null);
    save.mutate(body);
  };
  return (
    <div className="hh-evac-edit" role="group" aria-label={t('beneficiaries.medical.editEvacuationFor', { name: who })}>
      <PillGroup name={`evac-${need.id}`} legend={t('intake.medical.evacuated')} value={answer} onChange={(v) => { setAnswer(v as 'yes' | 'no'); if (v === 'no') setDate(''); }}
        options={[['yes', t('intake.tri.yes')], ['no', t('intake.tri.no')]]} />
      {answer === 'yes' && (
        <label className="field"><span className="label">{t('intake.medical.evacuatedOn')}</span>
          <input type="date" dir="ltr" value={date} onChange={(e) => setDate(e.target.value)} />
        </label>
      )}
      {problem && <Notice kind="error">{problem}</Notice>}
      <div className="hh-actions">
        <button type="button" className="primary compact" disabled={save.isPending} onClick={submit}>{t('beneficiaries.medical.saveEvacuation')}</button>
        <button type="button" className="neutral compact" onClick={onCancel}>{t('beneficiaries.medical.cancel')}</button>
      </div>
    </div>
  );
}
