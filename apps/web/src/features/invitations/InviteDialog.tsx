import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { INVITATION_WORDING, type InvitationConsentLevel } from '@bms/shared';
import { apiErrorText } from '../../api/error-text';
import { Field, Notice } from '../../ui/Field';
import { PillGroup } from '../../ui/PillGroup';
import { newIdempotencyKey } from '../assistance/log-model';
import { createInvitation, useAction, type RowInput } from './invitations-api';

/** The wording the staff member confirms for a consent level, in the viewer's language (the wording itself is fixed and versioned in @bms/shared). */
export function ConsentWording({ level, lang }: { level: InvitationConsentLevel; lang: 'ar' | 'en' }) {
  const { t } = useTranslation();
  return (
    <div className="inv-wording" data-testid="consent-wording">
      <span className="label">{t('invitations.form.wordingTitle')}</span>
      <p dir="auto">{INVITATION_WORDING[level][lang]}</p>
    </div>
  );
}

/** "One person": name, number and/or email, message language, the consent choice with its wording, and a live preview in the message's language. */
export function InviteDialog({ countryId, onSent }: { countryId: string; onSent: () => void }) {
  const { t, i18n } = useTranslation();
  const ui: 'ar' | 'en' = i18n.language === 'ar' ? 'ar' : 'en';
  const key = useRef(newIdempotencyKey());
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [language, setLanguage] = useState<'ar' | 'en'>(ui);
  const [level, setLevel] = useState<InvitationConsentLevel>('full');
  const [errors, setErrors] = useState<{ name?: string; contact?: string }>({});
  const send = useAction(
    (input: RowInput) => createInvitation(countryId, key.current, input),
    () => { onSent(); },
  );

  const submit = () => {
    const e: typeof errors = {};
    if (!name.trim()) e.name = t('invitations.form.needName');
    if (!phone.trim() && !email.trim()) e.contact = t('invitations.form.needContact');
    setErrors(e);
    if (Object.keys(e).length > 0) return;
    send.mutate({ name: name.trim(), ...(phone.trim() ? { phone: phone.trim() } : {}), ...(email.trim() ? { email: email.trim() } : {}), language, consentLevel: level });
  };
  const another = () => {
    key.current = newIdempotencyKey();
    setName(''); setPhone(''); setEmail(''); setErrors({});
    send.reset();
  };

  if (send.isSuccess) {
    return (
      <div className="inv-form">
        <Notice kind="ok">{t('invitations.form.sent', { name })}</Notice>
        <div className="inv-buttons"><button type="button" className="primary" onClick={another}>{t('invitations.form.another')}</button></div>
      </div>
    );
  }
  return (
    <form className="inv-form" noValidate onSubmit={(e) => { e.preventDefault(); submit(); }}>
      <div className="inv-grid">
        <Field id="inv-name" label={t('invitations.form.name')} required error={errors.name}>
          {(id, a11y) => <input id={id} dir="auto" autoComplete="off" value={name} onChange={(e) => setName(e.target.value)} {...a11y} />}
        </Field>
        <Field id="inv-phone" label={t('invitations.form.phone')} required error={errors.contact}>
          {(id, a11y) => <input id={id} type="tel" dir="ltr" inputMode="tel" autoComplete="off" value={phone} onChange={(e) => setPhone(e.target.value)} {...a11y} />}
        </Field>
        <Field id="inv-email" label={t('invitations.form.email')}>
          {(id) => <input id={id} type="email" dir="ltr" autoComplete="off" value={email} onChange={(e) => setEmail(e.target.value)} />}
        </Field>
      </div>
      <PillGroup name="inv-language" legend={t('invitations.form.language')} value={language} onChange={(v) => setLanguage(v as 'ar' | 'en')}
        options={[['ar', t('invitations.form.ar')], ['en', t('invitations.form.en')]]} />
      <PillGroup name="inv-consent" legend={t('invitations.form.consent')} value={level} required onChange={(v) => setLevel(v as InvitationConsentLevel)}
        options={[['full', t('invitations.form.consentFull')], ['invitation_only', t('invitations.form.consentOnly')]]} />
      <ConsentWording level={level} lang={ui} />
      <div className="inv-preview" lang={language} dir={language === 'ar' ? 'rtl' : 'ltr'} data-testid="invitation-preview">
        <span className="label" lang={ui} dir={ui === 'ar' ? 'rtl' : 'ltr'}>{t('invitations.form.previewTitle')}</span>
        <p>{t(language === 'ar' ? 'invitations.form.previewAr' : 'invitations.form.previewEn', { name: name.trim() || '…', link: t(language === 'ar' ? 'invitations.form.previewLinkAr' : 'invitations.form.previewLinkEn'), interpolation: { escapeValue: false } })}</p>
        <span className="inv-sub" lang={ui} dir={ui === 'ar' ? 'rtl' : 'ltr'}>{t('invitations.form.previewNote')}</span>
      </div>
      {send.isError && <Notice kind="error">{apiErrorText(send.error, t)}</Notice>}
      <div className="inv-buttons">
        <button type="submit" className="primary" disabled={send.isPending}>{t(send.isPending ? 'invitations.form.sending' : 'invitations.form.send')}</button>
      </div>
    </form>
  );
}
