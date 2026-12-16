import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import { errorText } from '../../api/locked';
import { useTranslation } from 'react-i18next';
import { api } from '../../api/client';
import { apiErrorText, refusal } from '../../api/error-text';
import { Notice } from '../../ui/Field';
import { closeState, type DistView } from './detail-model';

/**
 * The close bar (the mockup's note + Close button) and, once closed, Reopen for a Country Manager. Closing without a signed
 * sheet is allowed but asks first; the red alert then stays until a sheet is attached. A close the API refuses because
 * collections wait for an exchange rate says how many and that Finance must enter the rate. Closing twice returns the stored result.
 */
export function CloseBar({ dist, pendingRateCount, sheetCount, countryId, canReopen, onChanged }: {
  dist: DistView; pendingRateCount: number; sheetCount: number; countryId: string; canReopen: boolean; onChanged: () => void;
}) {
  const { t } = useTranslation();
  const headers = { 'x-country-id': countryId };
  const [pendingRate, setPendingRate] = useState(0);
  const [confirming, setConfirming] = useState(false);
  const [reopening, setReopening] = useState(false);
  const [reason, setReason] = useState('');
  const [lateUntil, setLateUntil] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const state = closeState(dist, sheetCount, Math.max(pendingRate, pendingRateCount));

  const close = useMutation({
    mutationFn: () => api(`/api/distributions/${dist.id}/close`, { headers, json: {} }),
    onSuccess: () => { setProblem(null); setConfirming(false); setPendingRate(0); onChanged(); },
    onError: (e) => {
      const r = refusal(e);
      setConfirming(false);
      if (r.code === 'pending_rate_events') setPendingRate(Number(r.vars.count) || 1);
      else setProblem(errorText(e, t));
    },
  });
  const reopen = useMutation({
    mutationFn: () => api(`/api/distributions/${dist.id}/reopen`, { headers, json: { reason: reason.trim(), ...(lateUntil ? { lateUntil } : {}) } }),
    onSuccess: () => { setProblem(null); setReopening(false); setReason(''); setLateUntil(''); onChanged(); },
    onError: (e) => setProblem(errorText(e, t)),
  });

  return (
    <div className="dd-close">
      <div className="dd-close-bar">
        <span className="dd-close-note" role="status">{t(state.note.key, state.note.vars)}</span>
        <span className="dd-actions">
          {dist.status === 'closed' && canReopen && !reopening && <button type="button" className="neutral" onClick={() => setReopening(true)}>{t('distributions.detail.close.reopen')}</button>}
          <button type="button" className="primary dd-close-btn" disabled={state.blocked || close.isPending || confirming} onClick={() => (sheetCount === 0 ? setConfirming(true) : close.mutate())}>
            {t(state.label === 'closed' ? 'distributions.detail.close.closed' : 'distributions.detail.close.close')}
          </button>
        </span>
      </div>
      {confirming && (
        <div className="notice error dd-confirm" role="alertdialog" aria-label={t('distributions.detail.close.confirmTitle')}>
          <p>{t('distributions.detail.close.confirmText')}</p>
          <div className="dd-actions">
            <button type="button" className="danger compact" disabled={close.isPending} onClick={() => close.mutate()}>{t('distributions.detail.close.confirmYes')}</button>
            <button type="button" className="neutral compact" onClick={() => setConfirming(false)}>{t('distributions.detail.close.confirmNo')}</button>
          </div>
        </div>
      )}
      {reopening && (
        <form className="dd-reopen" onSubmit={(e) => { e.preventDefault(); reopen.mutate(); }}>
          <p className="dl-hint">{t('distributions.detail.close.reopenHelp')}</p>
          <label className="dd-collector">
            <span className="label">{t('distributions.detail.close.reopenReason')}</span>
            <textarea rows={2} dir="auto" value={reason} maxLength={1000} onChange={(e) => setReason(e.target.value)} />
          </label>
          <label className="dd-collector">
            <span className="label">{t('distributions.detail.close.reopenDate')}</span>
            <input type="date" value={lateUntil} onChange={(e) => setLateUntil(e.target.value)} />
          </label>
          <div className="dd-actions">
            <button type="submit" className="primary compact" disabled={reopen.isPending || reason.trim().length < 10}>{t('distributions.detail.close.reopenConfirm')}</button>
            <button type="button" className="neutral compact" onClick={() => setReopening(false)}>{t('distributions.detail.row.cancel')}</button>
          </div>
        </form>
      )}
      {problem && <Notice kind="error">{problem}</Notice>}
      {dist.status === 'closed' && dist.closedWithoutSheet && <p role="alert" className="dd-alert">{t('distributions.detail.close.alert')}</p>}
    </div>
  );
}
