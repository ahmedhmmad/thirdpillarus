import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../../api/client';
import { apiErrorText } from '../../api/error-text';
import { isCountryLocked } from '../../api/locked';
import { Notice } from '../../ui/Field';
import { isOpen, type DistView } from './detail-model';
import { StaffPicker } from './StaffPicker';

/**
 * The assigned staff, changed here until the distribution closes, also on the day itself: the list decides who can use the main phone
 * and the supervisor PIN, so somebody missing from it must not wait until the day is over. Everything else stays locked while it is live.
 */
export function StaffPanel({ dist, countryId, onChanged, readOnly }: { dist: DistView; countryId: string; onChanged: () => void; readOnly: boolean }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [chosen, setChosen] = useState<string[] | null>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const assigned = dist.staff ?? [];
  const held = dist.fundingSource === 'held_trust';
  const editable = isOpen(dist) && !readOnly;
  const close = () => { setChosen(null); save.reset(); opener.current?.focus(); };
  const save = useMutation({
    mutationFn: (staffIds: string[]) => api(`/api/distributions/${dist.id}`, { method: 'PATCH', headers: { 'x-country-id': countryId }, json: { staffIds } }),
    onSuccess: async () => {
      // the edit form keeps its own copy
      await qc.invalidateQueries({ queryKey: ['distribution', dist.id] });
      onChanged();
      close();
    },
  });
  const nobody = held && chosen?.length === 0;
  return (
    <section className="card dd-card" aria-labelledby="dd-h-staff">
      <div className="dd-card-head">
        <span className="dd-card-title">
          <h2 id="dd-h-staff">{t('distributions.form.staff')}</h2>
          {editable && <span className="dl-hint">{t('distributions.detail.staff.intro')}</span>}
        </span>
        {editable && <button ref={opener} type="button" className="neutral compact" aria-expanded={chosen !== null} onClick={() => (chosen ? close() : setChosen(assigned.map((s) => s.userId)))}>{t('distributions.detail.staff.change')}</button>}
      </div>
      {chosen && editable ? (
        <form className="dd-addpanel" onSubmit={(e) => { e.preventDefault(); if (!nobody && !save.isPending) save.mutate(chosen); }}>
          <StaffPicker countryId={countryId} held={held} chosen={chosen} assigned={assigned} onChange={setChosen} titled />
          {nobody && <p role="alert" className="dd-over">{t('distributions.form.block.noStaff')}</p>}
          {save.isError && !isCountryLocked(save.error) && <Notice kind="error">{apiErrorText(save.error, t)}</Notice>}
          <div className="dd-actions">
            <button type="submit" className="primary compact" disabled={nobody || save.isPending}>{t('distributions.detail.staff.save')}</button>
            <button type="button" className="neutral compact" onClick={close}>{t('common.cancel')}</button>
          </div>
        </form>
      ) : assigned.length > 0 ? (
        <ul className="dd-stations">{assigned.map((s) => <li key={s.userId}><strong dir="auto">{s.nameEn}</strong></li>)}</ul>
      ) : <p className="dd-note">{t('distributions.detail.staff.none')}</p>}
    </section>
  );
}
