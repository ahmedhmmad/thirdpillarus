import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { errorText, isCountryLocked } from '../../api/locked';
import { api } from '../../api/client';
import { refusal } from '../../api/error-text';
import { Notice } from '../../ui/Field';
import { NoNames } from '../../ui/NoNames';
import { newIdempotencyKey } from '../assistance/log-model';
import { reasonTooShort, reversalErrorText } from '../assistance/money-model';

/**
 * "Request reversal" for a received family, inline (the 3a flow): one reversal request per collected item (the collection
 * counts as reversed, and the family can be collected again, once every item is), all with the one reason. Nothing changes
 * until the approvers decide. One Idempotency-Key per item per open panel, so a retry never sends twice. A closed
 * distribution is refused with who must reopen it.
 */
export function ReversalRequest({ eventIds, countryId, held, onClose, onDone }: {
  eventIds: string[]; countryId: string; held: boolean; onClose: () => void; onDone: () => void;
}) {
  const { t } = useTranslation();
  const keys = useRef(eventIds.map(() => newIdempotencyKey()));
  const [reason, setReason] = useState('');
  const [short, setShort] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [done, setDone] = useState<boolean[]>(() => eventIds.map(() => false));

  const submit = async () => {
    setFailure(null);
    if (reasonTooShort(reason)) { setShort(true); return; }
    setShort(false);
    setBusy(true);
    const next = [...done];
    try {
      for (const [i, id] of eventIds.entries()) {
        if (next[i]) continue;
        await api('/api/reversals', { headers: { 'x-country-id': countryId, 'Idempotency-Key': keys.current[i]! }, json: { target: 'event', targetId: id, reason: reason.trim() } });
        next[i] = true;
        setDone([...next]);
      }
      onDone();
    } catch (e) {
      const code = refusal(e).code;
      // The distribution's own refusals (closed, cancelled) have their own texts; the reversal ones come from the 3a catalog.
      // A locked country is said once, by the shell notice (errorText hands it over and returns no text).
      setFailure(isCountryLocked(e) || code === 'distribution_closed' || code === 'distribution_cancelled' ? errorText(e, t) : (() => { const x = reversalErrorText(e); return t(x.key, x.vars); })());
    } finally {
      setBusy(false);
    }
  };
  const finished = done.every(Boolean);
  return (
    <form className="dd-reversal" noValidate aria-label={t('reversal.title')} onSubmit={(e) => { e.preventDefault(); void submit(); }}>
      <strong>{t('reversal.title')}</strong>
      <p className="dd-note">{t(held ? 'reversal.needs.held' : 'reversal.needs.pool')}</p>
      {!finished && (
        <>
          <label className="dd-collector">
            <span className="label">{t('reversal.reason')}</span>
            <textarea rows={3} dir="auto" value={reason} aria-invalid={short || undefined} onChange={(e) => setReason(e.target.value)} />
            <span className={short ? 'error' : 'dl-hint'} role={short ? 'alert' : undefined}>{t(short ? 'reversal.reasonShort' : 'reversal.reasonHelp')}</span>
            <NoNames />
          </label>
          {eventIds.length > 1 && <p className="dl-hint">{t('distributions.detail.reversal.items', { done: done.filter(Boolean).length, total: eventIds.length })}</p>}
        </>
      )}
      {finished && <Notice kind="ok">{t('reversal.done')}</Notice>}
      {failure && <Notice kind="error">{failure}</Notice>}
      <div className="dd-actions">
        {!finished && <button type="submit" className="primary compact" disabled={busy}>{t(busy ? 'reversal.sending' : 'reversal.submit')}</button>}
        <button type="button" className="neutral compact" onClick={onClose}>{t(finished ? 'distributions.detail.add.done' : 'reversal.cancel')}</button>
      </div>
    </form>
  );
}
