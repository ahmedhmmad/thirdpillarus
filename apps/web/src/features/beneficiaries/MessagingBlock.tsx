import { useTranslation } from 'react-i18next';
import { Badge } from '../../ui/Badge';
import { Ltr } from '../../ui/Ltr';
import { messageTone, personName } from './reach-api';
import type { HouseholdReach } from './types';

/** Why a message was not sent, in two or three words after "Not sent:" (the long text of the Messages page is kept for the log). */
export function NotSent({ reason }: { reason: string }) {
  const { t } = useTranslation();
  const short = t(`reach.reason.${reason}`, { defaultValue: '' });
  return <span className="reach-why">{t('reach.notSent', { reason: short || t(`messages.suppress.${reason}`, { defaultValue: reason }) })}</span>;
}

/**
 * "Communications" of Profile.dc.html: where messages go (each person's phone and email, partly hidden) and every automatic message sent to
 * this family, newest first. Rows never carry a message text, a link or a full number.
 */
export function MessagingBlock({ reach }: { reach: HouseholdReach }) {
  const { t, i18n } = useTranslation();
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
      {reach.messages.length === 0 ? <p className="hh-muted">{t('reach.messages.none')}</p> : (
        <ul className="reach-history" aria-label={t('reach.messages.history')}>
          {reach.messages.map((m) => (
            <li key={m.id}>
              <span className="reach-msg-main">
                <strong>{m.purpose ? t(`messages.purpose.${m.purpose}`, { defaultValue: m.purpose }) : '—'}</strong>
                <span className="hh-meta">
                  {t(`messages.channel.${m.channel}`)} · <Ltr>{(m.sentAt ?? m.createdAt).slice(0, 10)}</Ltr>
                  {m.personId && named.get(m.personId) ? <> · <span dir="auto">{personName(named.get(m.personId), lang)}</span></> : null}
                </span>
              </span>
              <span className="reach-msg-status">
                <Badge tone={messageTone(m.status)} compact>{t(`messages.status.${m.status}`, { defaultValue: m.status })}</Badge>
                {m.status === 'suppressed' && m.suppressReason ? <NotSent reason={m.suppressReason} /> : null}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
