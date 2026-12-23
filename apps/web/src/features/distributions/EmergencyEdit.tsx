import { useMutation } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../../api/client';
import { errorText } from '../../api/locked';
import { Field, Notice } from '../../ui/Field';
import { TextInput } from '../../ui/inputs';
import { emergencyPayload, emergencyStart, type DistView } from './detail-model';
import { LocationPicker, type PickedLocation } from './LocationPicker';

/**
 * Emergency edit: the way round the lock while the distribution is live, for a Country Manager or a System Admin, with a reason that is
 * recorded. Not a <form>: Enter in the location search must not save. Once aid was handed over the date stays and there is no cancelling.
 */
export function EmergencyEdit({ dist, countryId, canAddLocation, onSaved, onClose }: {
  dist: DistView; countryId: string; canAddLocation: boolean; onSaved: () => void; onClose: () => void;
}) {
  const { t } = useTranslation();
  // What the panel opened on: only this person's own changes are sent, not what a colleague saved meanwhile.
  const [base] = useState(dist);
  const [form, setForm] = useState(() => emergencyStart(dist));
  const [place, setPlace] = useState<PickedLocation | null>(dist.location ?? null);
  const [ticked, setTicked] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  const [reason, setReason] = useState('');
  const set = (k: keyof typeof form) => (v: string) => setForm((f) => ({ ...f, [k]: v }));
  const collected = dist.recipientsCollected > 0;
  // A first handover can arrive while the panel is open: then neither the tick nor another date counts any more.
  const cancel = ticked && !collected;
  const date = collected ? base.date : form.date;
  const lateBefore = !cancel && date !== '' && form.lateUntil !== '' && form.lateUntil < date;
  const change = cancel ? { cancel: true as const } : emergencyPayload(base, { ...form, date, locationId: place?.id ?? '' });
  const save = useMutation({
    mutationFn: () => api(`/api/distributions/${dist.id}/emergency-edit`, { headers: { 'x-country-id': countryId }, json: { ...change, reason: reason.trim() } }),
    onSuccess: () => { onSaved(); onClose(); },
  });
  const ready = change !== null && !lateBefore && (cancel || (form.title.trim() !== '' && date !== '')) && reason.trim().length >= 10 && !save.isPending;
  return (
    <section className="card dd-card dd-emergency" aria-labelledby="dd-h-emergency">
      <div className="dd-card-head">
        <span className="dd-card-title">
          <h2 id="dd-h-emergency" ref={heading} tabIndex={-1}>{t('distributions.detail.emergency.title')}</h2>
          <span className="dl-hint">{t('distributions.detail.emergency.intro')}</span>
        </span>
      </div>
      <p className="dd-empty">{t('distributions.detail.emergency.tellStaff')}</p>
      {!cancel && (
        <>
          <Field id="dd-em-title" label={t('distributions.form.titleLabel')} required>{(id, a) => <TextInput id={id} {...a} value={form.title} onValueChange={set('title')} />}</Field>
          <div className="dd-emergency-grid">
            <Field id="dd-em-date" label={t('distributions.form.date')} required>{(id, a) => <input id={id} {...a} type="date" value={date} disabled={collected} aria-describedby={collected ? 'dd-em-fixed' : undefined} onChange={(e) => set('date')(e.target.value)} />}</Field>
            <Field id="dd-em-start" label={t('distributions.form.startTime')}>{(id) => <input id={id} type="time" dir="ltr" value={form.startTime} onChange={(e) => set('startTime')(e.target.value)} />}</Field>
            <Field id="dd-em-end" label={t('distributions.form.endTime')}>{(id) => <input id={id} type="time" dir="ltr" value={form.endTime} onChange={(e) => set('endTime')(e.target.value)} />}</Field>
            <Field id="dd-em-late" label={t('distributions.form.lateUntil')}>{(id) => <input id={id} type="date" value={form.lateUntil} onChange={(e) => set('lateUntil')(e.target.value)} />}</Field>
          </div>
          {lateBefore && <p role="alert" className="dd-over">{t('distributions.form.block.lateBeforeDate')}</p>}
          {collected && <p id="dd-em-fixed" className="dl-hint">{t('distributions.detail.emergency.dateFixed')}</p>}
          <LocationPicker countryId={countryId} chosen={place} canAdd={canAddLocation} onPick={setPlace} />
        </>
      )}
      {!collected && (
        <label className="dd-emergency-cancel">
          <input type="checkbox" checked={cancel} onChange={(e) => setTicked(e.target.checked)} />
          <span><strong>{t('distributions.detail.emergency.cancel')}</strong> <span className="dl-hint">{t('distributions.detail.emergency.cancelHelp')}</span></span>
        </label>
      )}
      <label className="dd-collector">
        <span className="label">{t('distributions.detail.emergency.reason')}</span>
        <textarea rows={2} dir="auto" value={reason} maxLength={1000} onChange={(e) => setReason(e.target.value)} />
      </label>
      {save.isError && <Notice kind="error">{errorText(save.error, t)}</Notice>}
      <div className="dd-actions">
        <button type="button" className={cancel ? 'danger compact' : 'primary compact'} disabled={!ready} onClick={() => save.mutate()}>{t(cancel ? 'distributions.detail.emergency.saveCancel' : 'distributions.detail.emergency.save')}</button>
        <button type="button" className="neutral compact" onClick={onClose}>{t('distributions.detail.emergency.back')}</button>
      </div>
    </section>
  );
}
