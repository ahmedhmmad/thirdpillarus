import { lazy, Suspense, useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { smsSegments } from '@bms/shared';
import { useTranslation } from 'react-i18next';
import { api } from '../../api/client';
import { apiErrorText } from '../../api/error-text';
import { Notice } from '../../ui/Field';
import { Badge } from '../../ui/Badge';
import { Ltr } from '../../ui/Ltr';
import { messageTone, personName, reachKey } from './reach-api';
import type { HouseholdReach, ThreadItem, ThreadPage } from './types';

// its own file: most visits never open it, and it brings the whole email layout
const SendEmail = lazy(() => import('./SendEmail').then((m) => ({ default: m.SendEmail })));

/** Why a message was not sent, in two or three words after "Not sent:" (the long text of the Messages page is kept for the log). */
export function NotSent({ reason }: { reason: string }) {
  const { t } = useTranslation();
  const short = t(`reach.reason.${reason}`, { defaultValue: '' });
  return <span className="reach-why">{t('reach.notSent', { reason: short || t(`messages.suppress.${reason}`, { defaultValue: reason }) })}</span>;
}

/**
 * "Communications" of Profile.dc.html: where messages go (each person's phone and email, partly hidden) and the thread with this family,
 * newest first: every message sent (never its text, a link or a full number) and every reply, as an incoming bubble with its text.
 * The profile read carries the first page; "Load more" reads the next one. `canReply`: whoever may only read gets no reply box and cannot send an email.
 */
export function MessagingBlock({ reach, householdId, countryId, canReply }: { reach: HouseholdReach; householdId: string; countryId: string; canReply: boolean }) {
  const { t, i18n } = useTranslation();
  const [more, setMore] = useState<{ items: ThreadItem[]; cursor: string | null } | null>(null);
  const [loading, setLoading] = useState(false);
  const [emailing, setEmailing] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const items = [...reach.thread.items, ...(more?.items ?? [])];
  const cursor = more ? more.cursor : reach.thread.nextCursor;
  const loadMore = async () => {
    if (!cursor) return;
    setLoading(true);
    setError(null);
    try {
      const page = await api<ThreadPage>(`/api/households/${encodeURIComponent(householdId)}/thread?cursor=${encodeURIComponent(cursor)}`, { headers: { 'x-country-id': countryId } });
      setMore((m) => ({ items: [...(m?.items ?? []), ...page.items], cursor: page.nextCursor }));
    } catch (e) {
      setError(e);
    } finally {
      setLoading(false);
    }
  };
  // The presigned URL is asked for on click (it lives five minutes), so the profile stays at its calls on load.
  const openMedia = async (id: string) => {
    setError(null);
    try {
      const r = await api<{ url: string }>(`/api/inbound-media/${encodeURIComponent(id)}/url`, { headers: { 'x-country-id': countryId }, cache: 'no-store' });
      window.open(r.url, '_blank', 'noopener,noreferrer');
    } catch (e) {
      setError(e);
    }
  };
  const lang = i18n.language;
  const named = new Map(reach.persons.map((p) => [p.id, p]));
  const people = reach.persons.filter((p) => p.contacts.length > 0);
  // the reply box goes under the newest reply from the family (the thread is newest first)
  const latestIn = items.find((m) => m.direction === 'in');
  return (
    <section className="card reach-block" aria-labelledby="reach-msg-h">
      <div className="reach-head">
        <h2 id="reach-msg-h">{t('reach.messages.title')}</h2>
        <p className="hh-muted">{t('reach.messages.help')}</p>
      </div>
      {people.length === 0 ? <p className="hh-muted">{t('reach.messages.noContacts')}</p> : (
        <ul className="reach-contacts">
          {people.map((p) => (
            <li key={p.id} className="tile">
              <strong dir="auto">{personName(p, lang)}</strong>
              <span className="hh-meta">{t(`beneficiaries.roles.${p.role}`, { defaultValue: t('beneficiaries.other') })}</span>
              {p.contacts.map((c) => (
                <span key={c.key} className="reach-contact">
                  <span className="hh-label">{t(c.kind === 'phone' ? 'reach.messages.phone' : 'reach.messages.email')}</span>
                  <Ltr>{c.masked}</Ltr>
                </span>
              ))}
            </li>
          ))}
        </ul>
      )}
      {canReply && (emailing
        ? <Suspense fallback={<p aria-busy="true">{t('common.loading')}</p>}><SendEmail reach={reach} householdId={householdId} countryId={countryId} onClose={() => setEmailing(false)} /></Suspense>
        : <button type="button" className="neutral reach-email-open" onClick={() => setEmailing(true)}>{t('reach.email.title')}</button>)}
      <h3>{t('reach.messages.history')}</h3>
      {items.length === 0 ? <p className="hh-muted">{t('reach.messages.none')}</p> : (
        <ul className="reach-history" aria-label={t('reach.messages.history')}>
          {items.map((m) => {
            const who = m.personId && named.get(m.personId) ? <> · <span dir="auto">{personName(named.get(m.personId), lang)}</span></> : null;
            const meta = <>{t(`messages.channel.${m.channel}`)} · <Ltr>{(m.sentAt ?? m.at).slice(0, 10)}</Ltr>{who}</>;
            if (m.direction === 'in') {
              return (
                <li key={m.id} className="reach-reply">
                  <span className="reach-bubble">
                    <span className="hh-label">{t('reach.messages.reply')}</span>
                    <span className="reach-bubble-text" dir="auto">{m.body || (m.media?.length ? null : t('reach.messages.emptyReply'))}</span>
                    {m.media?.map((x, i) => ('refused' in x
                      ? <span key={i} className="hh-meta">{t(x.refused === 'size' ? 'reach.messages.mediaTooLarge' : 'reach.messages.mediaRefused')}</span>
                      : <button key={x.id} type="button" className="neutral" onClick={() => void openMedia(x.id)}>{t('reach.messages.mediaOpen')}</button>))}
                    <span className="hh-meta">{meta}</span>
                  </span>
                  {m === latestIn && canReply ? <ReplyBox item={m} householdId={householdId} countryId={countryId} quiet={reach.quietHoursNow} /> : null}
                </li>
              );
            }
            const status = m.status ?? '';
            return (
              <li key={m.id}>
                <span className="reach-msg-main">
                  <strong>{m.freeText ? t('reach.messages.staffReply') : m.purpose ? t(`messages.purpose.${m.purpose}`, { defaultValue: m.purpose }) : m.emailTemplate ? <bdi>{m.emailTemplate}</bdi> : '—'}</strong>
                  <span className="hh-meta">{meta}</span>
                </span>
                <span className="reach-msg-status">
                  <Badge tone={messageTone(status)} compact>{t(`messages.status.${status}`, { defaultValue: status })}</Badge>
                  {(status === 'suppressed' || (status === 'failed' && m.freeText)) && m.suppressReason ? <NotSent reason={m.suppressReason} /> : null}
                </span>
              </li>
            );
          })}
        </ul>
      )}
      {error ? <Notice kind="error">{apiErrorText(error, t)}</Notice> : null}
      {cursor && <button type="button" className="neutral" disabled={loading} onClick={() => void loadMore()}>{t('common.loadMore')}</button>}
    </section>
  );
}

const WINDOW_MS = 24 * 3_600_000;

/**
 * The staff answer to the family's latest reply, in free text, under its bubble. Open for 24 hours after the family wrote (WhatsApp's
 * service window; the server checks again): it shows the hours left and, on SMS, how many parts the text takes. Outside the window it
 * says only an approved template can go. In quiet hours a warning shows above Send (the reply still goes at once).
 */
function ReplyBox({ item, householdId, countryId, quiet }: { item: ThreadItem; householdId: string; countryId: string; quiet: boolean }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [text, setText] = useState('');
  // One id per draft still unanswered: a retry after a dropped connection is the same request.
  const key = useRef(crypto.randomUUID());
  const send = useMutation({
    mutationFn: (body: string) => api<{ outboxId: string }>(`/api/households/${encodeURIComponent(householdId)}/replies`, {
      headers: { 'x-country-id': countryId, 'Idempotency-Key': key.current }, json: { inboundId: item.id, body },
    }),
    onSuccess: async () => {
      key.current = crypto.randomUUID();
      setText('');
      await qc.invalidateQueries({ queryKey: reachKey(householdId) });
    },
  });
  const left = Date.parse(item.at) + WINDOW_MS - Date.now();
  if (left <= 0) return <div className="reach-reply-box" data-reply-box><p className="hh-muted">{t('errors.reply_window_closed')}</p></div>;
  const body = text.trim();
  return (
    <div className="reach-reply-box" data-reply-box>
      <label className="hh-label" htmlFor={`reply-${item.id}`}>{t('reach.messages.replyLabel')}</label>
      <textarea id={`reply-${item.id}`} dir="auto" rows={3} maxLength={1000} value={text} onChange={(e) => { setText(e.target.value); send.reset(); }} />
      <span className="hh-meta">
        {t('reach.messages.hoursLeft', { hours: Math.ceil(left / 3_600_000) })}
        {item.channel === 'sms' && body ? <> · {t('reach.messages.segments', { count: smsSegments(body) })}</> : null}
      </span>
      {quiet ? <p className="reach-why">{t('reach.messages.quietWarning')}</p> : null}
      {send.isError ? <Notice kind="error">{apiErrorText(send.error, t)}</Notice> : null}
      {send.isSuccess ? <Notice kind="ok">{t('reach.messages.sent')}</Notice> : null}
      <button type="button" disabled={!body || send.isPending} onClick={() => send.mutate(body)}>{t('reach.messages.send')}</button>
    </div>
  );
}
