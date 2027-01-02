import { useMutation } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { errorText } from '../../api/locked';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { DISTRIBUTION_DENY_REASONS, Money, type DistributionDenyReason } from '@bms/shared';
import { api } from '../../api/client';
import { refusal } from '../../api/error-text';
import { formatDate, formatMoney, formatNumber, type Lang } from '../../i18n/format';
import { Badge, type Tone } from '../../ui/Badge';
import { Notice } from '../../ui/Field';
import { Ltr } from '../../ui/Ltr';
import { CashAmount } from './CashAmount';
import { ownAmount } from './distribution-model';
import { useCashChoices } from './useCashChoices';
import { HandoverFiles } from './HandoverFiles';
import { ReversalRequest } from './ReversalRequest';
import { isolate, newCollectionId, recipientActions, type DistView, type RecipientData, type RecipientPerms } from './detail-model';

const STATUS_TONE: Record<string, Tone> = { waiting: 'neutral', collected: 'solid', denied: 'danger', absent: 'warn' };

/**
 * One recipient (the mockup's family card). A waiting family shows the "Received" button for the aid, "Collected by" when more
 * than one adult could collect, and Aid Denied / Not Present. Pressing Received confirms the person was checked against the
 * record (identityChecked) and posts one collection with a UUID made for that attempt, so a retry cannot record it twice.
 * Undo of Denied or Not present is immediate; Undo of Received is a reversal request on the household's record (3a).
 */
export function RecipientRow({ row, dist, countryId, lang, tz, perms, onChanged }: {
  row: RecipientData; dist: DistView; countryId: string; lang: Lang; tz: string; perms: RecipientPerms; onChanged: () => void;
}) {
  const { t } = useTranslation();
  const headers = { 'x-country-id': countryId };
  const actions = recipientActions(row, perms).map((a) => a.kind);
  const [collector, setCollector] = useState(row.collectors[0]?.id ?? '');
  const [denying, setDenying] = useState(false);
  const [reason, setReason] = useState<DistributionDenyReason | ''>('');
  const [note, setNote] = useState('');
  const attempt = useRef<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [reversing, setReversing] = useState(false);

  const fail = (e: unknown) => {
    const r = refusal(e);
    // The time of the first collection is shown in the country's time zone, not as the server's UTC text.
    const at = r.vars.at ? formatDate(new Date(r.vars.at), tz, Intl.DateTimeFormat().resolvedOptions().timeZone, lang) : '';
    setProblem(errorText(e, t, at ? { at } : {}));
    if (r.code === 'already_collected') onChanged();
  };
  const receive = useMutation({
    mutationFn: () => {
      attempt.current ??= newCollectionId();
      return api(`/api/distributions/${dist.id}/collections`, {
        headers,
        json: { id: attempt.current, recipientId: row.id, method: 'manual', mode: 'online', deviceTime: new Date().toISOString(), collectedByPersonId: collector, identityChecked: true },
      });
    },
    onSuccess: () => { attempt.current = null; setProblem(null); onChanged(); },
    onError: fail,
  });
  const mark = useMutation({
    mutationFn: (v: { status: 'denied' | 'absent' }) => api(`/api/distributions/${dist.id}/marks`, {
      headers, json: { recipientId: row.id, status: v.status, ...(v.status === 'denied' ? { reason } : {}), ...(note.trim() ? { note: note.trim() } : {}) },
    }),
    onSuccess: () => { setProblem(null); setDenying(false); setReason(''); setNote(''); onChanged(); },
    onError: fail,
  });
  const undo = useMutation({
    mutationFn: () => api(`/api/distributions/${dist.id}/marks/${row.id}`, { method: 'DELETE', headers }),
    onSuccess: () => { setProblem(null); onChanged(); },
    onError: fail,
  });
  const move = useMutation({
    mutationFn: (stationId: string) => api(`/api/distributions/${dist.id}/recipients/station`, { headers, json: { recipientIds: [row.id], stationId } }),
    onSuccess: () => { setProblem(null); onChanged(); },
    onError: fail,
  });
  // One person's own cash: only while the distribution is pending (the API says why when a phone already holds the list).
  const cash = dist.items.find((i) => i.kind === 'cash');
  const canPrice = cash !== undefined && dist.status === 'pending' && row.status === 'waiting' && !perms.readOnly;
  const [own, setOwn] = useState<string | undefined>(undefined);
  const [pricing, setPricing] = useState(false);
  const choices = useCashChoices(dist, countryId, pricing);
  const price = useMutation({
    mutationFn: (amount: string | null) => api(`/api/distributions/${dist.id}/recipients/${row.id}/amount`, { method: 'PUT', headers, json: { amount } }),
    onSuccess: () => { setProblem(null); setPricing(false); onChanged(); },
    onError: fail,
  });
  const savePrice = () => {
    const amount = ownAmount(own, dist.currency);
    if (amount === undefined) setProblem(t('distributions.detail.row.badAmount'));
    else price.mutate(amount);
  };
  const busy = price.isPending || receive.isPending || mark.isPending || undo.isPending || move.isPending;

  const items = dist.items.map((i) => t(`distributions.kinds.${i.kind}`)).join(' + ');
  const when = row.collection ? formatDate(new Date(row.collection.receivedAt), tz, Intl.DateTimeFormat().resolvedOptions().timeZone, lang) : '';
  const statusText = row.status === 'collected'
    ? t('distributions.detail.row.received', { items }) + (row.collection?.collectedByName ? ` · ${t('distributions.detail.row.collectedBy', { name: isolate(row.collection.collectedByName) })}` : '')
    : t(`distributions.detail.row.status.${row.status}`, { defaultValue: row.status });
  const noCollector = row.collectors.length === 0;
  const isBeneficiary = collector === row.collectors[0]?.id;
  const reasonOk = reason !== '' && (reason !== 'other' || note.trim() !== '');
  const receiveLabel = dist.items.length === 1 ? t(`distributions.received.${dist.items[0]!.kind}`) : t('distributions.detail.row.receivedAll', { items });
  const refUi = row.householdRef ? <Ltr>{row.householdRef}</Ltr> : null;

  return (
    <div className="dd-recipient" data-status={row.status} role="listitem">
      <div className="dd-recipient-top">
        <Link to={`/beneficiaries/${row.householdId}`} className="dd-recipient-name">
          <span dir="auto">{row.name}</span>
          <span className="dl-sub">{refUi} · {t('distributions.detail.row.size', { count: row.size, n: formatNumber(row.size, lang) })}{row.via === 'override' ? ` · ${t('distributions.detail.row.override')}` : ''}</span>
        </Link>
        <span className="dd-chips">
          {row.fund === 'sadaqah' && dist.fundRule === 'zakat_and_sadaqah' && <Badge tone="warn" compact>{t('distributions.detail.row.sadaqah')}</Badge>}
          {row.fund === null && row.status !== 'collected' && <Badge tone="danger" compact>{t('distributions.detail.row.notEligible')}</Badge>}
          {row.collection?.late && <Badge tone="info" compact>{t('distributions.detail.row.late')}</Badge>}
          <Badge tone={STATUS_TONE[row.status] ?? 'neutral'}>{statusText}</Badge>
        </span>
      </div>
      {dist.unit === 'person' && <p className="dl-hint">{t('distributions.detail.row.guardianNote')}</p>}
      {cash && (row.amount || canPrice) && (
        <div className="dd-own">
          {pricing ? (
            <>
              <CashAmount name={row.name} value={own ?? ''} choices={choices} usual={cash.money.amount} currency={dist.currency} disabled={busy} onChange={(v, other) => setOwn(v === '' && !other ? undefined : v)} />
              <button type="button" className="primary compact" disabled={busy} onClick={savePrice}>{t('distributions.detail.row.saveAmount')}</button>
              <button type="button" className="neutral compact" disabled={busy} onClick={() => { setPricing(false); setProblem(null); }}>{t('common.cancel')}</button>
            </>
          ) : (
            <>
              <span>{t('distributions.detail.row.cash', { amount: isolate(formatMoney(Money.parse(row.amount ?? cash.money.amount, dist.currency), lang)) })}</span>
              {canPrice && <button type="button" className="quiet compact" aria-label={`${t('distributions.detail.row.changeAmount')} · ${row.name}`} onClick={() => { setOwn(row.amount ?? undefined); setPricing(true); }}>{t('distributions.detail.row.changeAmount')}</button>}
            </>
          )}
        </div>
      )}

      {row.status === 'collected' && row.collection && (
        <p className="dd-note">{t('distributions.detail.row.loggedAt', { when })}</p>
      )}
      {perms.seeFiles && row.collection?.id && <HandoverFiles distributionId={dist.id} collectionId={row.collection.id} countryId={countryId} attachments={row.collection.attachments ?? []} />}
      {row.status === 'denied' && <p className="dd-note">{t('distributions.detail.row.denied', { reason: row.deniedReason ? t(`distributions.denyReasons.${row.deniedReason}`, { defaultValue: row.deniedReason }) : '—' })}</p>}
      {row.status === 'absent' && <p className="dd-note">{t(perms.afterMainDay ? 'distributions.detail.row.absentLate' : 'distributions.detail.row.absentToday', { until: dist.lateUntil ?? dist.date })}</p>}
      {row.status === 'collected' && perms.collecting && !perms.canReverse && <p className="dl-hint">{t('distributions.detail.row.reversalNeedsRole')}</p>}
      {row.status === 'collected' && !perms.collecting && dist.status === 'closed' && <p className="dl-hint">{t('distributions.detail.row.closedNote')}</p>}

      {(actions.includes('receive') || actions.includes('late')) && !denying && (
        <>
          {row.collectors.length > 1 && (
            <label className="dd-collector">
              <span className="label">{t('distributions.detail.row.collectedByLabel')}</span>
              <select value={collector} onChange={(e) => setCollector(e.target.value)}>
                {row.collectors.map((c, i) => <option key={c.id} value={c.id}>{i === 0 ? t('distributions.detail.row.thePerson', { name: c.name }) : `${c.name} (${t(`distributions.detail.role.${c.role}`, { defaultValue: c.role })})`}</option>)}
              </select>
              <span className="dl-hint">{isBeneficiary ? t('distributions.detail.row.checkPhoto') : t('distributions.detail.row.onBehalf', { name: row.name })}</span>
            </label>
          )}
          {noCollector && <p className="dl-hint" role="note">{t('distributions.detail.row.noCollector')}</p>}
          {row.collectors.length === 1 && <p className="dl-hint">{t('distributions.detail.row.checkPhoto')}</p>}
        </>
      )}
      {!denying && actions.length > 0 && (
        <div className="dd-actions" role="group" aria-label={t('distributions.detail.row.markGroup', { name: row.name })}>
          {actions.includes('receive') && <button type="button" className="primary compact" disabled={busy || noCollector} onClick={() => receive.mutate()}>{receiveLabel}</button>}
          {actions.includes('late') && <button type="button" className="primary compact" disabled={busy || noCollector} onClick={() => receive.mutate()}>{t('distributions.detail.row.collectedLate')}</button>}
          {actions.includes('deny') && <button type="button" className="neutral compact dd-deny" disabled={busy} onClick={() => setDenying(true)}>{t('distributions.detail.row.deny')}</button>}
          {actions.includes('absent') && <button type="button" className="neutral compact" disabled={busy} onClick={() => mark.mutate({ status: 'absent' })}>{t('distributions.detail.row.absent')}</button>}
          {actions.includes('undo') && <button type="button" className="neutral compact" disabled={busy} onClick={() => undo.mutate()}>{t('distributions.detail.row.undo')}</button>}
          {actions.includes('request_reversal') && !reversing && <button type="button" className="neutral compact" disabled={(row.collection?.eventIds?.length ?? 0) === 0} onClick={() => setReversing(true)}>{t('distributions.detail.row.requestReversal')}</button>}
        </div>
      )}
      {actions.includes('request_reversal') && !reversing && <p className="dl-hint">{t('distributions.detail.row.reversalHelp')}</p>}
      {reversing && row.collection && <ReversalRequest eventIds={row.collection.eventIds} countryId={countryId} held={dist.fundingSource === 'held_trust'} onClose={() => setReversing(false)} onDone={onChanged} />}
      {denying && (
        <div className="dd-deny-form">
          <label className="dd-collector">
            <span className="label">{t('distributions.detail.row.denyReason')}</span>
            <select value={reason} aria-required="true" onChange={(e) => setReason(e.target.value as DistributionDenyReason | '')}>
              <option value="">{t('distributions.detail.row.denyChoose')}</option>
              {DISTRIBUTION_DENY_REASONS.map((r) => <option key={r} value={r}>{t(`distributions.denyReasons.${r}`)}</option>)}
            </select>
          </label>
          <label className="dd-collector">
            <span className="label">{t('distributions.detail.row.denyNote')}</span>
            <textarea rows={2} dir="auto" value={note} maxLength={500} placeholder={t('distributions.detail.row.denyPlaceholder')} onChange={(e) => setNote(e.target.value)} />
          </label>
          {reason === 'other' && note.trim() === '' && <p className="dl-hint">{t('distributions.detail.row.denyOtherNeedsNote')}</p>}
          <div className="dd-actions">
            <button type="button" className="danger compact" disabled={!reasonOk || busy} onClick={() => mark.mutate({ status: 'denied' })}>{t('distributions.detail.row.confirmDeny')}</button>
            <button type="button" className="neutral compact" onClick={() => { setDenying(false); setReason(''); setNote(''); }}>{t('distributions.detail.row.cancel')}</button>
          </div>
        </div>
      )}
      {row.status === 'waiting' && dist.stations.length > 1 && !perms.readOnly && (perms.collecting || dist.status === 'pending') && (
        <label className="dd-collector">
          <span className="label">{t('distributions.detail.row.station')}</span>
          <select value={row.stationId} disabled={busy} onChange={(e) => move.mutate(e.target.value)}>
            {dist.stations.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        </label>
      )}
      {problem && <Notice kind="error">{problem}</Notice>}
    </div>
  );
}
