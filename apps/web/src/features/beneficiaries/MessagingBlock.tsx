import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../../api/client';
import { apiErrorText } from '../../api/error-text';
import { Notice } from '../../ui/Field';
import { Badge } from '../../ui/Badge';
import { Ltr } from '../../ui/Ltr';
import { messageTone, personName } from './reach-api';
import type { HouseholdReach, ThreadItem, ThreadPage } from './types';

/** Why a message was not sent, in two or three words after "Not sent:" (the long text of the Messages page is kept for the log). */
export function NotSent({ reason }: { reason: string }) {
  const { t } = useTranslation();
  const short = t(`reach.reason.${reason}`, { defaultValue: '' });
  return <span className="reach-why">{t('reach.notSent', { reason: short || t(`messages.suppress.${reason}`, { defaultValue: reason }) })}</span>;
}

/**
 * "Communications" of Profile.dc.html: where messages go (each person's phone and email, partly hidden) and the thread with this family,
 * newest first: every automatic message sent (never its text, a link or a full number) and every reply, as an incoming bubble with its text.
 * The profile read carries the first page; "Load more" reads the next one.
 */
export function MessagingBlock({ reach, householdId, countryId }: { reach: HouseholdReach; householdId: string; countryId: string }) {
  const { t, i18n } = useTranslation();
  const [more, setMore] = useState<{ items: ThreadItem[]; cursor: string | null } | null>(null);
  const [loading, setLoading] = useState(false);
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
  const lang = i18n.language;
  const named = new Map(reach.persons.map((p) => [p.id, p]));
  const people = reach.persons.filter((p) => p.contacts.length > 0);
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
                    <span className="reach-bubble-text" dir="auto">{m.body || t('reach.messages.emptyReply')}</span>
                    <span className="hh-meta">{meta}</span>
                  </span>
                </li>
              );
            }
            const status = m.status ?? '';
            return (
              <li key={m.id}>
                <span className="reach-msg-main">
                  <strong>{m.purpose ? t(`messages.purpose.${m.purpose}`, { defaultValue: m.purpose }) : '—'}</strong>
                  <span className="hh-meta">{meta}</span>
                </span>
                <span className="reach-msg-status">
                  <Badge tone={messageTone(status)} compact>{t(`messages.status.${status}`, { defaultValue: status })}</Badge>
                  {status === 'suppressed' && m.suppressReason ? <NotSent reason={m.suppressReason} /> : null}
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
