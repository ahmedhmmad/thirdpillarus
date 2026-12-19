import { useTranslation } from 'react-i18next';
import { Badge } from '../../ui/Badge';
import { Ltr } from '../../ui/Ltr';
import { personName } from './reach-api';
import type { HouseholdReach, ReachChannel } from './types';

const PURPOSES = ['application_updates', 'digital_id', 'assistance_notifications', 'distribution_reminders'] as const;
const PHONE_CHANNELS: ReachChannel[] = ['whatsapp', 'sms'];
const EMAIL_CHANNELS: ReachChannel[] = ['email'];

/**
 * "Privacy and messages" of Profile.dc.html: what each person agreed to, per contact point, channel and kind of message. A channel never
 * stands in for another (WhatsApp consent is not SMS consent), so each cell is its own Yes / No / not recorded.
 */
export function ConsentBlock({ reach }: { reach: HouseholdReach }) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const people = reach.persons.filter((p) => p.contacts.length > 0 || reach.consent.some((c) => c.personId === p.id));
  const anyConsent = reach.consent.length > 0;
  return (
    <section className="card reach-block" aria-labelledby="reach-consent-h">
      <div className="reach-head">
        <h2 id="reach-consent-h">{t('reach.consent.title')}</h2>
        <p className="hh-muted">{t('reach.consent.help')}</p>
      </div>
      {!anyConsent && <p className="hh-muted" data-testid="no-consent">{t('reach.consent.none')}</p>}
      {people.map((p) => (
        <div key={p.id} className="reach-person" role="group" aria-label={personName(p, lang)}>
          <h3 dir="auto">{personName(p, lang)}</h3>
          {p.contacts.length === 0 ? <p className="hh-muted">{t('reach.consent.noContact')}</p> : p.contacts.map((c) => {
            const mine = reach.consent.filter((k) => k.personId === p.id && k.contactKey === c.key);
            const channels = c.kind === 'phone' ? PHONE_CHANNELS : EMAIL_CHANNELS;
            const latest = mine.map((k) => k.recordedAt).sort().at(-1);
            const source = mine.find((k) => k.recordedAt === latest)?.source;
            return (
              <div key={c.key} className="reach-contact-consent">
                <p className="reach-contact-line"><span className="hh-label">{t(c.kind === 'phone' ? 'reach.messages.phone' : 'reach.messages.email')}</span> <Ltr>{c.masked}</Ltr></p>
                <table className="table reach-consent-table">
                  <thead>
                    <tr><th scope="col">{t('reach.consent.purpose')}</th>{channels.map((ch) => <th key={ch} scope="col">{t(`messages.channel.${ch}`)}</th>)}</tr>
                  </thead>
                  <tbody>
                    {PURPOSES.map((pu) => (
                      <tr key={pu}>
                        <th scope="row">{t(`reach.consent.purposes.${pu}`)}</th>
                        {channels.map((ch) => {
                          const k = mine.find((x) => x.channel === ch && x.purpose === pu);
                          return (
                            <td key={ch} data-cell={`${ch}:${pu}`}>
                              {k ? <Badge tone={k.status === 'granted' ? 'solid' : 'muted'} compact>{t(k.status === 'granted' ? 'reach.consent.yes' : 'reach.consent.no')}</Badge> : <span className="hh-meta">{t('reach.consent.notRecorded')}</span>}
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
                {latest && <p className="hh-meta">{t('reach.consent.recorded', { source: t(`reach.consent.sources.${source}`, { defaultValue: source ?? '' }) })} <Ltr>{latest.slice(0, 10)}</Ltr></p>}
              </div>
            );
          })}
        </div>
      ))}
    </section>
  );
}
