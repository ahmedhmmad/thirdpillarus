import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api } from '../../api/client';
import { Notice } from '../../ui/Field';
import { Ltr } from '../../ui/Ltr';
import { countriesWith, useMe } from '../auth/me';

interface DuplicateHit { householdId: string; countryId: string; refCode: string | null; status: string; personName: string; matchedOn: 'id' | 'phone' | 'name_dob' }

/**
 * Registered families that look like this application (same ID, phone, or name and date of birth). It only warns: relatives often share a
 * phone, so the approver compares and decides; a match opens in a new tab, or the decision being typed would be lost. The query stays outside ['review'], which every decision refreshes before its panel closes.
 */
export function DuplicateNotice({ itemId, countryId }: { itemId: string; countryId: string }) {
  const { t } = useTranslation();
  const me = useMe().data;
  const dups = useQuery({ queryKey: ['review-duplicates', itemId], queryFn: () => api<{ items: DuplicateHit[] }>(`/api/review/${itemId}/duplicates`, { headers: { 'x-country-id': countryId } }), retry: false });
  if (dups.isError) return <Notice kind="error">{t('review.dup.failed')}</Notice>;
  if (dups.isPending) return <p className="rv-help" role="status">{t('review.dup.checking')}</p>;
  if (!dups.data.items.length) return null;
  const records = new Set(countriesWith(me, 'records').map((c) => c.countryId));
  return (
    <section className="rv-dup" aria-label={t('review.dup.title')}>
      <p className="rv-dup-title">{t('review.dup.title')}</p>
      <p className="rv-help">{t('review.dup.help', { reason: t('review.denyReasons.duplicate') })}</p>
      <ul>
        {dups.data.items.map((d, i) => (
          <li key={`${d.householdId}-${i}`}>
            {records.has(d.countryId) ? <Link to={`/beneficiaries/${d.householdId}?country=${d.countryId}`} target="_blank" rel="noopener noreferrer" dir="auto">{d.personName}<span className="visually-hidden"> ({t('review.dup.newTab')})</span></Link> : <span dir="auto">{d.personName}</span>}
            {' · '}{d.refCode ? <Ltr>{d.refCode}</Ltr> : t('intake.dup.noRef')} · {t(`beneficiaries.statuses.${d.status}`)} · {t(`intake.dup.on.${d.matchedOn}`)}
          </li>
        ))}
      </ul>
    </section>
  );
}
