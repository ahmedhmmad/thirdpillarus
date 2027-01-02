import { useEffect, useRef } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api } from '../../api/client';
import { apiErrorText } from '../../api/error-text';
import type { Lang } from '../../i18n/format';
import { Badge } from '../../ui/Badge';
import { Notice } from '../../ui/Field';
import { DateText, Ltr } from '../../ui/Ltr';
import { costText, messageHeaders, statusTone, useMessage, whenText, type MessageDetail as Detail, type QueueResult, type TimelineEvent } from './messages-api';

/** What the row says under its status chip (why it waits, why it was not sent, that nobody knows if it went). */
export function statusNote(m: { status: string; suppressReason: string | null; holdReason: string | null; outcomeUnknown: boolean }, t: (k: string, o?: Record<string, unknown>) => string): string | null {
  if (m.status === 'awaiting_investigation') return t('messages.awaiting');
  if (m.status === 'suppressed' && m.suppressReason) return t(`messages.suppress.${m.suppressReason}`, { defaultValue: m.suppressReason });
  if ((m.status === 'queued' || m.status === 'processing') && m.holdReason) return t(`messages.hold.${m.holdReason}`, { defaultValue: m.holdReason });
  return null;
}

function eventText(e: TimelineEvent, t: (k: string, o?: Record<string, unknown>) => string): string {
  switch (e.kind) {
    case 'status': return t('messages.timeline.status', { status: t(`messages.status.${e.status}`, { defaultValue: e.status }) });
    case 'suppressed': return e.reason ? t('messages.timeline.suppressedWhy', { reason: t(`messages.suppress.${e.reason}`, { defaultValue: e.reason }) }) : t('messages.timeline.suppressed');
    case 'fallback': return t('messages.timeline.fallback', { channel: t(`messages.channel.${e.channel}`, { defaultValue: e.channel }) });
    case 'handed_over': return t('messages.timeline.handed_over', { channel: t(`messages.channel.${e.channel}`, { defaultValue: e.channel }) });
    default: return t(`messages.timeline.${e.kind}`);
  }
}

/** One message: who it went to (masked), what happened to it, and the two actions of a final message. */
export function MessageDetail({ countryId, id, lang, onClose }: { countryId: string; id: string; lang: Lang; onClose: () => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const q = useMessage(countryId, id);
  const heading = useRef<HTMLHeadingElement>(null);
  // One id per click that is still unanswered: a retry after a dropped connection is the same message, a new click after an answer is a new one.
  const action = useRef(crypto.randomUUID());
  useEffect(() => { heading.current?.focus(); }, [id]);

  const send = useMutation({
    mutationFn: (what: 'resend' | 'other') => {
      const m = q.data!;
      const other = m.channel === 'whatsapp' ? 'sms' : 'whatsapp';
      return what === 'resend'
        ? api<QueueResult>(`/api/messages/${id}/resend`, { headers: messageHeaders(countryId), json: { actionId: action.current } })
        : api<QueueResult>(`/api/messages/${id}/send-other-channel`, { headers: messageHeaders(countryId), json: { channel: other } });
    },
    onSuccess: async () => {
      action.current = crypto.randomUUID();
      await qc.invalidateQueries({ queryKey: ['messages', countryId] });
      await qc.invalidateQueries({ queryKey: ['message', countryId, id] });
    },
  });

  const m: Detail | undefined = q.data;
  const note = m ? statusNote(m, t) : null;
  const otherChannel = m?.channel === 'whatsapp' ? 'sms' : 'whatsapp';
  return (
    <section className="card msg-detail" aria-labelledby="msg-detail-h">
      <div className="msg-head">
        <h2 id="msg-detail-h" ref={heading} tabIndex={-1}>{t('messages.detail.title')}</h2>
        <button type="button" className="neutral compact" onClick={onClose}>{t('messages.detail.close')}</button>
      </div>
      {q.isPending && <p aria-busy="true">{t('common.loading')}</p>}
      {q.isError && <Notice kind="error">{apiErrorText(q.error, t)}</Notice>}
      {m && (
        <>
          <dl className="msg-pairs">
            <div><dt>{t('messages.cols.to')}</dt><dd>{m.maskedPhone ? <Ltr>{m.maskedPhone}</Ltr> : t('messages.noNumber')}</dd></div>
            <div><dt>{t('messages.detail.family')}</dt><dd>{m.householdRef ? <Ltr>{m.householdRef}</Ltr> : '—'}</dd></div>
            <div><dt>{t('messages.cols.message')}</dt><dd>{m.purpose ? t(`messages.purpose.${m.purpose}`) : m.emailTemplate ? <bdi>{m.emailTemplate}</bdi> : '—'}</dd></div>
            <div><dt>{t('messages.cols.channel')}</dt><dd>{t(`messages.channel.${m.channel}`)}</dd></div>
            <div><dt>{t('messages.detail.language')}</dt><dd>{m.language ? t(`messages.language.${m.language}`) : '—'}</dd></div>
            <div><dt>{t('messages.cols.status')}</dt><dd><Badge tone={statusTone(m.status)} compact>{t(`messages.status.${m.status}`, { defaultValue: m.status })}</Badge></dd></div>
            <div><dt>{t('messages.cols.cost')}</dt><dd><Ltr>{costText(m.costMicros ?? m.estCostMicros, lang)}</Ltr>{m.costMicros === null && m.estCostMicros !== null ? ` ${t('messages.detail.estimated')}` : ''}</dd></div>
            {m.lastError && <div><dt>{t('messages.detail.lastError')}</dt><dd>{t(`messages.error.${m.lastError}`, { defaultValue: '' }) || <Ltr>{m.lastError}</Ltr>}</dd></div>}
          </dl>
          {note && <Notice kind="error">{note}</Notice>}
          <h3>{t('messages.timeline.title')}</h3>
          <ol className="msg-timeline">
            {m.timeline.map((e, i) => (
              <li key={`${e.at}-${i}`}><DateText>{whenText(e.at, lang)}</DateText><span>{eventText(e, t)}</span></li>
            ))}
          </ol>
          {send.isError && <Notice kind="error">{apiErrorText(send.error, t)}</Notice>}
          {send.isSuccess && <Notice kind="ok">{send.data.status === 'queued' ? t('messages.actions.queued') : t('messages.actions.suppressed', { reason: t(`messages.suppress.${send.data.reason}`, { defaultValue: send.data.reason ?? '' }) })}</Notice>}
          {m.final ? (
            (m.canResend || m.canSendOtherChannel) && (
              <div className="msg-actions">
                {m.canResend && <button type="button" className="primary" disabled={send.isPending} onClick={() => send.mutate('resend')}>{t('messages.actions.resend')}</button>}
                {m.canSendOtherChannel && <button type="button" className="neutral" disabled={send.isPending} onClick={() => send.mutate('other')}>{t(`messages.actions.other_${otherChannel}`)}</button>}
              </div>
            )
          ) : (
            <p className="msg-help">{t('messages.actions.notFinal')}</p>
          )}
        </>
      )}
    </section>
  );
}
