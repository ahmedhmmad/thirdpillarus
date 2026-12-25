import { useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Money } from '@bms/shared';
import { api } from '../../api/client';
import { formatDate, formatMoney, type Lang } from '../../i18n/format';
import { Badge } from '../../ui/Badge';
import { Field, Notice } from '../../ui/Field';
import { NoNames } from '../../ui/NoNames';
import { nameOf } from '../beneficiaries/types';
import { HandoverFiles } from '../distributions/HandoverFiles';
import {
  DECISION_NOTE_MIN, DUPLICATE_OUTCOMES, DUPLICATE_REASONS, decisionBody, decisionErrorText, keyFor,
  type CollectionDetailData, type DuplicatePairData,
} from './review-model';

const itemLabel = (t: (k: string) => string, i: { type: string; item: string | null }) => (i.type === 'other' && i.item ? i.item : t(`assistance.types.${i.type}`));

/** One handover: when, where, by whom, and each aid item with its fund and whether it was reversed. */
function Handover({ title, c, distributionId, countryId, seeFiles, tz, lang, current }: { title: string; c: CollectionDetailData; distributionId: string; countryId: string; seeFiles: boolean; tz: string; lang: Lang; current?: boolean }) {
  const { t } = useTranslation();
  return (
    <section className={`rv-handover${current ? ' is-current' : ''}`} aria-label={title} data-testid={current ? 'handover-second' : 'handover-first'}>
      <h4>{title}</h4>
      <p className="rv-handover-when">
        {formatDate(new Date(c.receivedAt), tz, tz, lang)}
        {c.late && <> <Badge tone="warn" compact>{t('review.distributions.pair.late')}</Badge></>}
        {c.reversed && <> <Badge tone="muted" compact>{t('review.distributions.pair.reversed')}</Badge></>}
      </p>
      {c.clockGap && <p className="rv-help rv-clock" role="note"><Badge tone="warn" compact>{t('review.distributions.pair.clockGapBadge')}</Badge> {t('review.distributions.pair.clockGap')}</p>}
      <dl>
        <div><dt>{t('review.distributions.pair.station')}</dt><dd dir="auto">{c.station.name}</dd></div>
        <div><dt>{t('review.distributions.pair.staff')}</dt><dd dir="auto">{c.staff.name ?? ''}</dd></div>
        <div><dt>{t('review.distributions.pair.collectedBy')}</dt><dd dir="auto">{nameOf(c.collectedBy, lang)}</dd></div>
        {c.mode && <div><dt>{t('review.distributions.pair.mode')}</dt><dd>{t(`review.distributions.pair.modeValue.${c.mode}`)}</dd></div>}
        {c.receipt && <div><dt>{t('review.distributions.pair.receipt')}</dt><dd>{t(`review.distributions.pair.receiptValue.${c.receipt}`)}</dd></div>}
        {c.overrideReason && <div><dt>{t('review.distributions.pair.reasonGiven')}</dt><dd dir="auto">{c.overrideReason}</dd></div>}
      </dl>
      {(c.files?.signature || c.files?.thumbprint) && (
        <div className="rv-receipt-files">
          {c.files.signature && <img className="rv-receipt-img" src={c.files.signature} alt={t('review.distributions.pair.signatureAlt')} />}
          {c.files.thumbprint && <img className="rv-receipt-img" src={c.files.thumbprint} alt={t('review.distributions.pair.thumbprintAlt')} />}
        </div>
      )}
      {seeFiles && <HandoverFiles className="rv-receipt-files" distributionId={distributionId} collectionId={c.id} countryId={countryId} attachments={c.files?.attachments ?? []} />}
      <ul className="rv-handover-items">
        {c.items.map((i) => (
          <li key={i.eventId} className={i.status === 'reversed' ? 'is-reversed' : undefined}>
            <span dir="auto">{itemLabel(t, i)}</span>
            <span className="rv-amount">{formatMoney(Money.parse(i.amount, i.currency), lang)}</span>
            <Badge tone={i.fund === 'zakat' ? 'solid' : 'neutral'} compact>{t(`assistance.funds.${i.fund}`)}</Badge>
            {i.status === 'reversed' && <Badge tone="muted" compact>{t('review.distributions.pair.reversed')}</Badge>}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The two handovers side by side (the first is null when its record is gone). `seeFiles`: the viewer holds `records`. */
export function DuplicatePair({ pair, countryId, seeFiles, tz, lang }: { pair: DuplicatePairData; countryId: string; seeFiles: boolean; tz: string; lang: Lang }) {
  const { t } = useTranslation();
  const common = { distributionId: pair.distribution.id, countryId, seeFiles, tz, lang };
  return (
    <div className="rv-pair" role="group" aria-label={t('review.distributions.pair.title')} data-testid="duplicate-pair">
      {pair.first ? <Handover title={t('review.distributions.pair.first')} c={pair.first} {...common} /> : <p className="rv-help">{t('review.distributions.pair.firstGone')}</p>}
      <Handover title={t('review.distributions.pair.second')} c={pair.second} {...common} current />
    </div>
  );
}

/**
 * The decision on a second collection: the two handovers, then the outcome (Keep as recorded, Move to sadaqah, Reverse) and,
 * separately, the reason (Staff error, Fraud, Other + a note). One Idempotency-Key per distinct body; each refusal is shown in words.
 */
export function DecidePanel({ collectionId, countryId, seeFiles, tz, lang, onClose }: { collectionId: string; countryId: string; seeFiles: boolean; tz: string; lang: Lang; onClose: () => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const headers = { 'x-country-id': countryId };
  const pair = useQuery({
    queryKey: ['distribution-review-pair', countryId, collectionId],
    queryFn: () => api<DuplicatePairData>(`/api/distribution-review/duplicates/${collectionId}`, { headers }),
    retry: false, staleTime: 0,
  });
  const [outcome, setOutcome] = useState('');
  const [reason, setReason] = useState('');
  const [note, setNote] = useState('');
  const [tried, setTried] = useState(false);
  const key = useRef(keyFor()).current;
  const body = decisionBody(outcome, reason, note);
  const m = useMutation({
    mutationFn: (b: NonNullable<typeof body>) => api(`/api/distribution-review/duplicates/${collectionId}/decision`, { method: 'POST', headers: { ...headers, 'Idempotency-Key': key(b) }, json: b }),
    onSuccess: async () => {
      // The pair leaves the list; a move or reverse also opened and approved 3a reversals and may have added sadaqah events.
      await Promise.all([
        qc.invalidateQueries({ queryKey: ['distribution-review', countryId] }),
        qc.invalidateQueries({ queryKey: ['review-money', countryId] }),
        qc.invalidateQueries({ queryKey: ['household-assistance'] }),
      ]);
      onClose();
    },
  });
  const submit = (ev: FormEvent) => {
    ev.preventDefault();
    setTried(true);
    if (body && !m.isPending) m.mutate(body);
  };
  const failure = m.isError ? decisionErrorText(m.error, t, tz, lang) : null;
  const needsReason = outcome !== '' && outcome !== 'keep_as_recorded';
  const noteMissing = reason === 'other' && note.trim().length < DECISION_NOTE_MIN;
  const d = pair.data?.decision ?? null;
  return (
    <form className="tile rv-panel" noValidate aria-label={t('review.distributions.decide')} onSubmit={submit} data-testid="decide-panel">
      <h3>{t('review.distributions.pair.title')}</h3>
      {pair.isPending && <p>{t('review.distributions.pair.loading')}</p>}
      {pair.isError && <Notice kind="error">{decisionErrorText(pair.error, t, tz, lang) || t('review.distributions.pair.loadFailed')}</Notice>}
      {pair.data && <DuplicatePair pair={pair.data} countryId={countryId} seeFiles={seeFiles} tz={tz} lang={lang} />}
      {d ? (
        <Notice kind="ok">
          <strong>{t('review.distributions.decidedTitle')}</strong>{' '}
          {t('review.distributions.decidedLine', { outcome: t(`review.distributions.outcome.${d.outcome}`), date: formatDate(new Date(d.decidedAt), tz, tz, lang) })}
          {d.reason && <> · {t('review.distributions.decidedReason', { reason: t(`review.distributions.reason.${d.reason}`) })}</>}
        </Notice>
      ) : pair.data && (
        <>
          <fieldset className="pill-group">
            <legend>{t('review.distributions.outcome.legend')}</legend>
            <div className="pill-choices">
              {DUPLICATE_OUTCOMES.map((o) => (
                <label key={o} className="pill-choice"><input type="radio" name={`outcome-${collectionId}`} value={o} checked={outcome === o} onChange={() => setOutcome(o)} /><span>{t(`review.distributions.outcome.${o}`)}</span></label>
              ))}
            </div>
            {outcome && <p className="rv-help">{t(`review.distributions.outcome.${outcome}_help`)}</p>}
          </fieldset>
          <fieldset className="pill-group">
            <legend>{t('review.distributions.reason.legend')}</legend>
            <div className="pill-choices">
              {DUPLICATE_REASONS.map((r) => (
                <label key={r} className="pill-choice"><input type="radio" name={`reason-${collectionId}`} value={r} checked={reason === r} onChange={() => setReason(r)} /><span>{t(`review.distributions.reason.${r}`)}</span></label>
              ))}
            </div>
            <p className="rv-help">{t(needsReason ? 'review.distributions.reason.required' : 'review.distributions.reason.optional')}</p>
            {reason === 'fraud' && <p className="rv-help">{t('review.distributions.reason.fraudNote')}</p>}
          </fieldset>
          <Field id={`note-${collectionId}`} label={t('review.distributions.note.label')} error={tried && noteMissing ? t('review.distributions.note.requiredHelp') : undefined}>
            {(id, a11y) => <><textarea id={id} dir="auto" rows={3} value={note} onChange={(e) => setNote(e.target.value)} {...a11y} /><NoNames /></>}
          </Field>
          {tried && !body && !noteMissing && <p role="alert" className="field-error">{t('review.distributions.incomplete')}</p>}
        </>
      )}
      {failure && <Notice kind="error">{failure}</Notice>}
      <div className="rv-panel-actions">
        {pair.data && !d && <button type="submit" className="primary" disabled={m.isPending}>{m.isPending ? t('review.distributions.working') : t('review.distributions.confirm')}</button>}
        <button type="button" className="neutral" onClick={onClose}>{t(d ? 'review.distributions.close' : 'review.distributions.cancel')}</button>
      </div>
    </form>
  );
}
