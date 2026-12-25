import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ERASURE_REASONS, type ErasureBlocker, type ErasureReason, type HouseholdErasure } from '@bms/shared';
import { api } from '../../api/client';
import { formatDay, type Lang } from '../../i18n/format';
import { Notice } from '../../ui/Field';
import { Ltr } from '../../ui/Ltr';
import { TextInput } from '../../ui/inputs';
import { bodyOf, EField, errorKey, Problem } from './errors';

const day = (iso: string, lang: Lang) => formatDay(iso.slice(0, 10), lang);

function Blockers({ items, lang }: { items: ErasureBlocker[]; lang: Lang }) {
  const { t } = useTranslation();
  return (
    <ul className="hh-missing">
      {items.map((b) => <li key={b.code}>{t(`erasure.blockers.${b.code}`, { date: b.clearsOn ? formatDay(b.clearsOn, lang) : '' })}</li>)}
    </ul>
  );
}

/** Top of the family page while a deletion waits, and for good after it was done. Everybody who opens the family sees it. */
export function ErasureNotice({ erasure, householdId, countryId, canErase, lang }: { erasure: HouseholdErasure; householdId: string; countryId: string; canErase: boolean; lang: Lang }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const cancel = useMutation({
    mutationFn: () => api(`/api/erasures/${encodeURIComponent(erasure.id)}/cancel`, { method: 'POST', headers: { 'x-country-id': countryId } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['household', householdId] }),
  });
  if (erasure.status !== 'waiting') {
    return <Notice kind="ok">{t('erasure.done', { date: day(erasure.erasedAt!, lang) })}</Notice>;
  }
  const by = (lang === 'ar' ? erasure.requestedBy?.nameAr || erasure.requestedBy?.nameEn : erasure.requestedBy?.nameEn || erasure.requestedBy?.nameAr) ?? '';
  return (
    <section className="card" aria-label={t('erasure.waitingTitle')}>
      <h2>{t('erasure.waitingTitle')}</h2>
      <p className="hh-waiting">{t('erasure.waiting', { date: day(erasure.runAfter, lang) })}{by && <> {t('erasure.askedBy')} <bdi>{by}</bdi></>}</p>
      {erasure.blockers.length > 0 && <><p className="hh-waiting">{t('erasure.waitingBlocked')}</p><Blockers items={erasure.blockers} lang={lang} /></>}
      {canErase ? (
        <>
          <Problem k={cancel.isError ? errorKey(cancel.error) : null} />
          <div className="hh-actions"><button type="button" disabled={cancel.isPending} onClick={() => cancel.mutate()}>{t('erasure.cancel')}</button></div>
        </>
      ) : <p className="hh-muted">{t('erasure.whoCancels')}</p>}
    </section>
  );
}

/** The Country Manager's form, at the end of the family tab. The reference code is typed, so that the wrong family is not deleted by a slip. */
export function ErasureRequest({ householdId, refCode, countryId, lang }: { householdId: string; refCode: string | null; countryId: string; lang: Lang }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState<ErasureReason | ''>('');
  const [code, setCode] = useState('');
  const [errors, setErrors] = useState<{ reason?: string; code?: string }>({});
  const ask = useMutation({
    mutationFn: () => api(`/api/households/${encodeURIComponent(householdId)}/erasure`, { headers: { 'x-country-id': countryId }, json: { reason, ...(refCode ? { refCode: code.trim() } : {}) } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['household', householdId] }),
  });
  const submit = () => {
    const e = {
      ...(reason ? {} : { reason: 'beneficiaries.err.required' }),
      ...(refCode && code.trim().toUpperCase() !== refCode.toUpperCase() ? { code: 'erasure.err.refMismatch' } : {}),
    };
    setErrors(e);
    if (Object.keys(e).length === 0) ask.mutate();
  };
  const blockers = (bodyOf(ask.error).params as { blockers?: ErasureBlocker[] } | undefined)?.blockers;
  return (
    <section className="card" aria-labelledby="er-title">
      <h2 id="er-title">{t('erasure.title')}</h2>
      <p className="hh-muted">{t('erasure.intro')}</p>
      {!open ? <div className="hh-actions"><button type="button" onClick={() => setOpen(true)}>{t('erasure.start')}</button></div> : (
        <form noValidate className="hh-stack" aria-labelledby="er-title" onSubmit={(e) => { e.preventDefault(); submit(); }}>
          <div>
            <p className="hh-waiting">{t('erasure.goes')}</p>
            <p className="hh-waiting">{t('erasure.stays')}</p>
            <p className="hh-waiting">{t('erasure.when')}</p>
          </div>
          <div className="grid">
            <EField id="er-reason" label={t('common.reason')} err={errors.reason}>
              {(i, a) => (
                <select id={i} {...a} value={reason} onChange={(e) => setReason(e.target.value as ErasureReason | '')}>
                  <option value="">{t('intake.choose')}</option>
                  {ERASURE_REASONS.map((r) => <option key={r} value={r}>{t(`erasure.reasons.${r}`)}</option>)}
                </select>
              )}
            </EField>
            {refCode && <EField id="er-code" label={t('erasure.typeCode')} err={errors.code}>{(i, a) => <TextInput id={i} {...a} dir="ltr" autoComplete="off" value={code} onValueChange={setCode} />}</EField>}
          </div>
          {refCode && <p className="hh-muted">{t('erasure.codeIs')} <Ltr>{refCode}</Ltr></p>}
          {ask.isError && (blockers ? <div role="alert" className="notice error">{t('erasure.err.blocked')}<Blockers items={blockers} lang={lang} /></div> : <Problem k={errorKey(ask.error)} />)}
          <div className="hh-actions">
            <button type="submit" className="danger" disabled={ask.isPending}>{t('erasure.submit')}</button>
            <button type="button" onClick={() => { setOpen(false); setErrors({}); ask.reset(); }}>{t('common.cancel')}</button>
          </div>
        </form>
      )}
    </section>
  );
}
