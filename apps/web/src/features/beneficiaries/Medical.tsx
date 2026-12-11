import { useTranslation } from 'react-i18next';
import { Money, type CurrencyCode } from '@bms/shared';
import { formatMoney, type Lang } from '../../i18n/format';
import { nameOf, type Household } from './types';

/** Rendered only when the API returned medicalNeeds (the caller holds `medical`). */
export function Medical({ household }: { household: Household }) {
  const { t, i18n } = useTranslation();
  const lang = (i18n.language === 'ar' ? 'ar' : 'en') as Lang;
  const needs = household.medicalNeeds ?? [];
  if (needs.length === 0) return <p>{t('beneficiaries.medical.none')}</p>;
  return (
    <table className="table">
      <thead>
        <tr>
          <th>{t('beneficiaries.docs.person')}</th><th>{t('beneficiaries.medical.conditions')}</th><th>{t('beneficiaries.medical.diagnosis')}</th>
          <th>{t('beneficiaries.medical.treatment')}</th><th>{t('intake.medical.urgency')}</th><th>{t('beneficiaries.medical.cost')}</th>
        </tr>
      </thead>
      <tbody>
        {needs.map((n) => (
          <tr key={n.id}>
            <td dir="auto">{nameOf(household.members.find((m) => m.id === n.personId), lang)}</td>
            <td dir="auto">{n.conditions.join(', ')}</td>
            <td dir="auto">{n.diagnosis}</td>
            <td dir="auto">{n.treatment}</td>
            <td>{n.urgency ? t(`intake.medical.urgencies.${n.urgency}`, { defaultValue: t('beneficiaries.other') }) : ''}</td>
            <td>{n.monthlyCost ? <span dir="ltr">{formatMoney(Money.fromMinor(BigInt(n.monthlyCost.minor), n.monthlyCost.currency as CurrencyCode), lang)}</span> : ''}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
