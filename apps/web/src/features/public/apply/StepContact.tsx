import { Check, Field } from './fields';
import type { Errors } from './model';
import { phoneExample, t, tt } from './strings';
import type { ApplyConfig, Draft, Lang } from './types';

export function StepContact({ lang, draft, errors, update, blur, config, label }: {
  lang: Lang; draft: Draft; errors: Errors; update: (p: Partial<Draft>) => void; blur: () => void; config: ApplyConfig; label: (id: string, today: string) => string;
}) {
  const c = config.consent;
  return (
    <>
      <section className="apl-card" aria-labelledby="apl-h-2">
        <h2 id="apl-h-2" className="apl-h2">{tt(lang).steps[2]}</h2>
        <Field id="phone" label={label('phone', t(lang, 'phone'))} lang={lang} error={errors.phone} help={t(lang, 'phoneHelp', { example: phoneExample(config.country.phoneCode) })}>
          {(a) => <input {...a} type="tel" inputMode="tel" autoComplete="tel" dir="ltr" value={draft.phone ?? ''} onChange={(e) => update({ phone: e.target.value })} onBlur={blur} maxLength={40} />}
        </Field>
        {config.familyEmailAllowed ? (
          <Field id="email" label={label('email', t(lang, 'email'))} lang={lang} error={errors.email}>
            {(a) => <input {...a} type="email" inputMode="email" autoComplete="email" dir="ltr" value={draft.email ?? ''} onChange={(e) => update({ email: e.target.value })} onBlur={blur} maxLength={320} />}
          </Field>
        ) : null}
      </section>
      <section className="apl-card" aria-labelledby="apl-h-consent">
        <h2 id="apl-h-consent" className="apl-h2">{t(lang, 'consentTitle')}</h2>
        <Check id="privacy" checked={draft.privacyAccepted === true} lang={lang} error={errors.privacyAccepted} onChange={(v) => { update({ privacyAccepted: v }); blur(); }}>
          {c.privacy[lang]}
        </Check>
        <h3 className="apl-h3">{t(lang, 'messagesTitle')}</h3>
        <p className="apl-note">{c.declineNote[lang]}</p>
        <Check id="whatsapp" checked={draft.whatsapp === true} lang={lang} onChange={(v) => { update({ whatsapp: v }); blur(); }}>{c.whatsapp[lang]}</Check>
        <Check id="sms" checked={draft.sms === true} lang={lang} onChange={(v) => { update({ sms: v }); blur(); }}>{c.sms[lang]}</Check>
        {config.familyEmailAllowed ? (
          <Check id="emailOptIn" checked={draft.emailOptIn === true} lang={lang} onChange={(v) => { update({ emailOptIn: v }); blur(); }}>{c.email[lang]}</Check>
        ) : null}
      </section>
    </>
  );
}


