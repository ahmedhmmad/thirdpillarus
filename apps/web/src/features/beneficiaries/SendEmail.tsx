import { useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { CountryReachSettingsSchema, familyEmailOn } from '@bms/shared';
import { renderFamilyEmail } from '@bms/shared/src/messaging/family-email';
import { CUSTOM_EMAIL_CONSENT, type FamilyEmailQueued } from '@bms/shared/src/messaging/family-email-texts';
import { api } from '../../api/client';
import { apiErrorText } from '../../api/error-text';
import { useCountries } from '../../api/hooks';
import { Notice } from '../../ui/Field';
import { EmailPreview } from '../messages/EmailPreview';
import { useEmailTemplates } from '../messages/email-templates-api';
import { personName, reachKey } from './reach-api';
import type { HouseholdReach } from './types';

/**
 * Staff send this family one of the emails a System Admin made, to one person who agreed to assistance notifications by email. They see it as
 * the family will, in the family's language, before they press Send. When nothing can be sent, it says why and who can change that.
 */
export function SendEmail({ reach, householdId, countryId, onClose }: { reach: HouseholdReach; householdId: string; countryId: string; onClose: () => void }) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const templates = useEmailTemplates(countryId);
  const countries = useCountries();
  const [templateId, setTemplateId] = useState('');
  const [personId, setPersonId] = useState('');
  // One id per email still unanswered: a second press, or a retry after a dropped connection, is the same request.
  const key = useRef(crypto.randomUUID());
  const send = useMutation({
    mutationFn: (json: { templateId: string; personId: string }) => api<FamilyEmailQueued>(`/api/households/${encodeURIComponent(householdId)}/emails`, { headers: { 'x-country-id': countryId, 'Idempotency-Key': key.current }, json }),
    onSuccess: async () => {
      key.current = crypto.randomUUID();
      setTemplateId('');
      await qc.invalidateQueries({ queryKey: reachKey(householdId) });
    },
  });
  const choose = (set: (v: string) => void) => (e: { target: { value: string } }) => { key.current = crypto.randomUUID(); set(e.target.value); send.reset(); };

  const settings = CountryReachSettingsSchema.safeParse(countries.data?.items.find((c) => c.id === countryId)?.settings ?? {});
  const agreed = new Set(reach.consent.filter((c) => c.channel === 'email' && c.purpose === CUSTOM_EMAIL_CONSENT && c.status === 'granted').map((c) => c.personId));
  const people = reach.persons.filter((p) => !p.deceased && agreed.has(p.id));
  const ready = (templates.data ?? []).filter((x) => !x.hidden && x.texts);
  const person = people.find((p) => p.id === personId) ?? people[0];
  const template = ready.find((x) => x.id === templateId);
  const why = settings.success && countries.data && !familyEmailOn(settings.data, 'custom') ? t('errors.family_email_off')
    : people.length === 0 ? t('reach.email.noConsent') : templates.data && ready.length === 0 ? t('reach.email.none') : null;
  const mail = template?.texts && person && settings.success ? renderFamilyEmail({
    purpose: 'custom', language: reach.language, texts: template.texts[reach.language], data: { name: { ar: person.nameAr, en: person.nameEn } },
    link: '', stopLink: 'https://example.org/', baseUrl: window.location.origin, contact: settings.data,
  }) : null;

  return (
    <form className="tile reach-email" aria-label={t('reach.email.title')} onSubmit={(e) => { e.preventDefault(); if (template && person) send.mutate({ templateId: template.id, personId: person.id }); }}>
      <h3>{t('reach.email.title')}</h3>
      {(templates.isPending || countries.isPending) && <p aria-busy="true">{t('common.loading')}</p>}
      {templates.isError && <Notice kind="error">{apiErrorText(templates.error, t)}</Notice>}
      {why ? <p>{why}</p> : templates.data && countries.data && (
        <>
          <div className="field">
            <label className="label" htmlFor="se-template">{t('reach.email.which')}</label>
            <select id="se-template" value={templateId} onChange={choose(setTemplateId)}>
              <option value="">{t('reach.email.choose')}</option>
              {ready.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
            </select>
          </div>
          <div className="field">
            <label className="label" htmlFor="se-person">{t('reach.email.to')}</label>
            <select id="se-person" value={person?.id ?? ''} onChange={choose(setPersonId)}>
              {people.map((p) => <option key={p.id} value={p.id}>{personName(p, i18n.language)}</option>)}
            </select>
            <span className="hh-meta">{t('reach.email.who')}</span>
          </div>
          {mail && <p className="tp-subject"><span>{t('emailTemplates.subject')}</span> <bdi lang={reach.language}>{mail.subject}</bdi></p>}
          {mail && <EmailPreview html={mail.html} title={t('reach.email.preview')} />}
        </>
      )}
      {send.isError && <Notice kind="error">{apiErrorText(send.error, t)}</Notice>}
      {send.isSuccess && <Notice kind="ok">{t(`reach.email.sent.${send.data.waits ?? 'now'}`)}</Notice>}
      <div className="hh-actions">
        {!why && <button type="submit" disabled={!mail || send.isPending}>{t('reach.email.send')}</button>}
        <button type="button" className="neutral" onClick={onClose}>{t('emailTemplates.close')}</button>
      </div>
    </form>
  );
}
