import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Money } from '@bms/shared';
import { api } from '../../api/client';
import { formatDay, formatMoney, type Lang } from '../../i18n/format';
import { newIdempotencyKey, type Text } from '../assistance/log-model';
import { isCountryLocked, reportRefusal } from '../../api/locked';
import { reasonTooShort, reversalErrorText, type HistoryRow } from '../assistance/money-model';
import { Notice } from '../../ui/Field';
import { NoNames } from '../../ui/NoNames';

/**
 * "Request reversal" for one assistance event: a reason of 10 or more characters, then POST /api/reversals. The request does
 * not change the event; an approver does (a Country Manager, and Finance too when zakat held in trust paid for it), so the
 * panel says which approvals are needed before anything happens. One Idempotency-Key per open panel, so a retry cannot send twice.
 */
export function ReverseDialog({ row, countryId, lang, typeLabel, onClose, onDone }: {
  row: HistoryRow; countryId: string; lang: Lang; typeLabel: string; onClose: () => void; onDone: () => void;
}) {
  const { t } = useTranslation();
  const key = useRef(newIdempotencyKey());
  const [reason, setReason] = useState('');
  const [short, setShort] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<Text | null>(null);
  const submit = async () => {
    setFailure(null);
    if (reasonTooShort(reason)) { setShort(true); return; }
    setShort(false);
    setBusy(true);
    try {
      await api('/api/reversals', {
        method: 'POST', headers: { 'x-country-id': countryId, 'Idempotency-Key': key.current },
        json: { target: 'event', targetId: row.id, reason: reason.trim() },
      });
      onDone();
    } catch (e) {
      if (isCountryLocked(e)) reportRefusal(e); // said once, by the shell notice
      setFailure(isCountryLocked(e) ? null : reversalErrorText(e));
    } finally {
      setBusy(false);
    }
  };
  const id = `rv-${row.id}`;
  return (
    <form className="card hh-reverse" noValidate aria-labelledby={`${id}-h`} data-testid="reverse-panel" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
      <h3 id={`${id}-h`}>{t('reversal.title')}</h3>
      <p className="hh-muted" dir="auto">
        {t('reversal.about', { type: typeLabel, date: formatDay(row.eventDate, lang), amount: formatMoney(Money.parse(row.amount, row.currency), lang) })}
      </p>
      <p className="tile tone-warn hh-needs">{t(row.fundingSource === 'held_trust' ? 'reversal.needs.held' : 'reversal.needs.pool')}</p>
      <div className="field">
        <label className="label" htmlFor={`${id}-reason`}>{t('reversal.reason')}</label>
        <textarea id={`${id}-reason`} dir="auto" rows={3} value={reason} aria-invalid={short || undefined} aria-describedby={`${id}-help`} onChange={(e) => setReason(e.target.value)} />
        <span id={`${id}-help`} className={short ? 'error' : 'hh-muted'} role={short ? 'alert' : undefined}>{t(short ? 'reversal.reasonShort' : 'reversal.reasonHelp')}</span>
        <NoNames />
      </div>
      {failure && <Notice kind="error">{t(failure.key, failure.vars)}</Notice>}
      <div className="hh-actions">
        <button type="submit" className="primary" disabled={busy}>{t(busy ? 'reversal.sending' : 'reversal.submit')}</button>
        <button type="button" onClick={onClose}>{t('reversal.cancel')}</button>
      </div>
    </form>
  );
}
