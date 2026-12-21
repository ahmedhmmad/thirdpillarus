import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../../api/client';
import { apiErrorText } from '../../api/error-text';
import { isCountryLocked } from '../../api/locked';
import { formatNumber, type Lang } from '../../i18n/format';
import { Notice } from '../../ui/Field';
import { isOpen, type DistView, type RecipientData } from './detail-model';

/**
 * Stations (a mockup gap, plan call 9): every distribution has a default station; more are added here until it closes, and
 * a waiting family is moved to another one from its row. The count is of the recipients loaded on this page.
 */
export function StationsPanel({ dist, rows, countryId, lang, onChanged, readOnly = false }: {
  dist: DistView; rows: RecipientData[]; countryId: string; lang: Lang; onChanged: () => void; readOnly?: boolean;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState('');
  const add = useMutation({
    mutationFn: () => api(`/api/distributions/${dist.id}/stations`, { headers: { 'x-country-id': countryId }, json: { name: name.trim() } }),
    onSuccess: () => { setName(''); onChanged(); },
  });
  const editable = isOpen(dist) && !readOnly;
  return (
    <section className="card dd-card" aria-labelledby="dd-h-stations">
      <div className="dd-card-head">
        <span className="dd-card-title">
          <h2 id="dd-h-stations">{t('distributions.detail.stations.title')}</h2>
          <span className="dl-hint">{t('distributions.detail.stations.intro')}</span>
        </span>
      </div>
      <ul className="dd-stations">
        {dist.stations.map((s) => (
          <li key={s.id}><strong dir="auto">{s.name}</strong><span className="dl-sub">{t('distributions.detail.stations.count', { count: rows.filter((r) => r.stationId === s.id && r.status !== 'removed').length, n: formatNumber(rows.filter((r) => r.stationId === s.id && r.status !== 'removed').length, lang) })}</span></li>
        ))}
      </ul>
      {editable && (
        <form className="dd-add" onSubmit={(e) => { e.preventDefault(); if (name.trim()) add.mutate(); }}>
          <input aria-label={t('distributions.detail.stations.nameLabel')} placeholder={t('distributions.detail.stations.namePlaceholder')} value={name} maxLength={100} onChange={(e) => setName(e.target.value)} />
          <button type="submit" className="neutral compact" disabled={add.isPending || !name.trim()}>{t('distributions.detail.stations.add')}</button>
        </form>
      )}
      {add.isError && !isCountryLocked(add.error) && <Notice kind="error">{apiErrorText(add.error, t)}</Notice>}
    </section>
  );
}
