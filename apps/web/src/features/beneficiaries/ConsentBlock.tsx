import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api } from '../../api/client';
import { apiErrorText } from '../../api/error-text';
import { Badge } from '../../ui/Badge';
import { Notice } from '../../ui/Field';
import { Ltr } from '../../ui/Ltr';
import { TextInput } from '../../ui/inputs';
import { personName, reachKey } from './reach-api';
import type { HouseholdReach, ReachChannel } from './types';

const PURPOSES = ['application_updates', 'digital_id', 'assistance_notifications', 'distribution_reminders'] as const;
type Purpose = (typeof PURPOSES)[number];
const PHONE_CHANNELS: ReachChannel[] = ['whatsapp', 'sms'];
const EMAIL_CHANNELS: ReachChannel[] = ['email'];

/** "Stop emails": the person asked for no more email on this address. Every kind of message is withdrawn, with the reason; the send job checks it again. */
function StopEmails({ personId, email, householdId, countryId }: { personId: string; email: string; householdId: string; countryId: string }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [missing, setMissing] = useState(false);
  const id = `stop-${personId}-${email}`;
  const stop = useMutation({
    mutationFn: () => api(`/api/persons/${encodeURIComponent(personId)}/messaging-consent`, {
      headers: { 'x-country-id': countryId },
      json: { contact: { email }, status: 'withdrawn', purposes: PURPOSES, channels: EMAIL_CHANNELS, reason: reason.trim() },
    }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: reachKey(householdId) });
      setOpen(false);
      setReason('');
    },
  });
  return (
    <>
      <div className="hh-actions">
        <button type="button" className="neutral" aria-expanded={open} disabled={stop.isPending} onClick={() => { setOpen(!open); setMissing(false); stop.reset(); }}>{t('reach.consent.stop.button')}</button>
      </div>
      {open && (
        <form className="reach-revoke" noValidate onSubmit={(e) => { e.preventDefault(); setMissing(!reason.trim()); if (reason.trim()) stop.mutate(); }}>
          <label htmlFor={id}>{t('reach.consent.stop.reason')}</label>
          <TextInput id={id} value={reason} onValueChange={setReason} aria-invalid={missing || undefined} />
          {missing && <p role="alert" className="error">{t('reach.consent.stop.reasonRequired')}</p>}
          <div className="hh-actions"><button type="submit" className="danger" disabled={stop.isPending}>{t('reach.consent.stop.confirm')}</button></div>
          {stop.isError && <Notice kind="error">{apiErrorText(stop.error, t)}</Notice>}
        </form>
      )}
    </>
  );
}

/** The person agreed to emails on this address: staff record the kinds they said yes to. Nothing is ticked beforehand. */
function RecordEmails({ personId, email, householdId, countryId, purposes, stopped }: { personId: string; email: string; householdId: string; countryId: string; /** The kinds not agreed yet. */ purposes: readonly Purpose[]; /** Any of them was withdrawn before. */ stopped: boolean }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [ticked, setTicked] = useState<readonly Purpose[]>([]);
  const [missing, setMissing] = useState(false);
  const chosen = purposes.filter((p) => ticked.includes(p));
  const grant = useMutation({
    mutationFn: () => api(`/api/persons/${encodeURIComponent(personId)}/messaging-consent`, {
      headers: { 'x-country-id': countryId },
      json: { contact: { email }, status: 'granted', purposes: chosen, channels: EMAIL_CHANNELS },
    }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: reachKey(householdId) });
      setOpen(false);
      setTicked([]);
    },
  });
  return (
    <>
      <div className="hh-actions">
        <button type="button" className="neutral" aria-expanded={open} disabled={grant.isPending} onClick={() => { setOpen(!open); setTicked([]); setMissing(false); grant.reset(); }}>{t('reach.consent.grant.button')}</button>
      </div>
      {open && (
        <form className="reach-revoke" noValidate onSubmit={(e) => { e.preventDefault(); setMissing(chosen.length === 0); if (chosen.length > 0) grant.mutate(); }}>
          {stopped && <p className="hh-muted">{t('reach.consent.grant.stoppedNote')}</p>}
          <fieldset className="pill-group">
            <legend>{t('reach.consent.grant.what')}</legend>
            <div className="pill-choices">
              {purposes.map((p) => (
                <label key={p} className="pill-choice"><input type="checkbox" checked={ticked.includes(p)} onChange={() => setTicked(ticked.includes(p) ? ticked.filter((x) => x !== p) : [...ticked, p])} /><span>{t(`reach.consent.purposes.${p}`)}</span></label>
              ))}
            </div>
          </fieldset>
          {missing && chosen.length === 0 && <p role="alert" className="error">{t('reach.consent.grant.required')}</p>}
          <div className="hh-actions"><button type="submit" className="primary" disabled={grant.isPending}>{t('reach.consent.grant.confirm')}</button></div>
          {grant.isError && <Notice kind="error">{apiErrorText(grant.error, t)}</Notice>}
        </form>
      )}
    </>
  );
}

/**
 * "Privacy and messages" of Profile.dc.html: what each person agreed to, per contact point, channel and kind of message. A channel never
 * stands in for another (WhatsApp consent is not SMS consent), so each cell is its own Yes / No / not recorded.
 */
export function ConsentBlock({ reach, householdId, countryId, canEdit }: { reach: HouseholdReach; householdId: string; countryId: string; canEdit: boolean }) {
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
            const notAgreed = PURPOSES.filter((pu) => !mine.some((k) => k.purpose === pu && k.status === 'granted'));
            const stopped = PURPOSES.every((pu) => mine.some((k) => k.purpose === pu && k.status === 'withdrawn'));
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
                {c.kind === 'email' && (stopped
                  ? <p role="status">{t('reach.consent.stop.stopped')}</p>
                  : canEdit && <StopEmails personId={p.id} email={c.key.slice(2)} householdId={householdId} countryId={countryId} />)}
                {c.kind === 'email' && canEdit && !p.deceased && notAgreed.length > 0
                  && <RecordEmails personId={p.id} email={c.key.slice(2)} householdId={householdId} countryId={countryId} purposes={notAgreed} stopped={mine.some((k) => k.status === 'withdrawn')} />}
              </div>
            );
          })}
        </div>
      ))}
    </section>
  );
}
