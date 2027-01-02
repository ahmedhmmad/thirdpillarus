import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { CountryReachSettingsSchema, familyEmailOn, type MessagePurpose } from '@bms/shared';
import { apiErrorText } from '../../api/error-text';
import { useCountries } from '../../api/hooks';
import { Badge, type Tone } from '../../ui/Badge';
import { Notice } from '../../ui/Field';
import { Ltr } from '../../ui/Ltr';
import { EmailEditor, EMAIL_DETAILS, NO_WORK, type EmailWork, subjectOf, textInUse, useEmailTexts } from './EmailEditor';
import { TWILIO_TEMPLATES_URL, useTemplates, type TemplateRow } from './messages-api';

const stateTone = (s: string): Tone => (s === 'approved' ? 'success' : s === 'pending' ? 'warn' : s === 'rejected' || s === 'missing' || s === 'disabled' ? 'danger' : 'neutral');
const LANGS = ['en', 'ar'] as const;
/** In the mockup's order. */
const ORDER = Object.keys(EMAIL_DETAILS) as MessagePurpose[];

/**
 * Message templates (TemplateEditor.dc.html): choose a message; its WhatsApp template and its email stand side by side, each in its own card.
 * WhatsApp wording is edited in Twilio. Email wording is edited here (owner, 2027-01-02; the mockup still sends it to the developer).
 */
export function TemplatesPage({ countryId, canEdit }: { countryId: string; canEdit: boolean }) {
  const { t } = useTranslation();
  const [purpose, setPurpose] = useState<MessagePurpose>('invitation');
  const [work, setWork] = useState<Partial<Record<MessagePurpose, EmailWork>>>({});
  const wa = useTemplates(countryId, true);
  const emails = useEmailTexts(countryId);
  const country = useCountries().data?.items.find((c) => c.id === countryId);
  const reach = useMemo(() => {
    const r = CountryReachSettingsSchema.safeParse(country?.settings ?? {});
    return r.success ? r.data : CountryReachSettingsSchema.parse({});
  }, [country]);
  const status = !reach.familyEmailAllowed ? 'off' : familyEmailOn(reach, purpose) ? 'on' : 'approval';
  const now = work[purpose] ?? NO_WORK;
  const change = (f: (w: EmailWork) => EmailWork) => setWork((all) => ({ ...all, [purpose]: f(all[purpose] ?? NO_WORK) }));
  const hasDraft = now.typed !== null || (emails.data ?? []).some((v) => v.purpose === purpose && v.version === null);
  // the fields are further down the page: go there
  const edit = () => { change((w) => ({ ...w, editing: true })); const h = document.getElementById('tp-email'); h?.scrollIntoView?.(); h?.focus({ preventScroll: true }); };
  const unused = (wa.data ?? []).filter((x) => x.usedFor.length === 0);

  return (
    <div className="tp-page">
      <div role="group" aria-label={t('emailTemplates.choose')} className="tp-pick">
        {ORDER.map((p) => <button key={p} type="button" className="pill" aria-pressed={p === purpose} onClick={() => setPurpose(p)}>{t(`messages.purpose.${p}`)}</button>)}
      </div>

      <div className="tp-cards">
        <section className="card tp-card" aria-labelledby="tp-wa">
          <h2 id="tp-wa">{t('messages.templates.whatsapp')}</h2>
          {wa.isPending && <p aria-busy="true">{t('common.loading')}</p>}
          {wa.isError && <Notice kind="error">{apiErrorText(wa.error, t)}</Notice>}
          {wa.data && LANGS.map((l) => <WhatsAppTile key={l} lang={l} rows={wa.data.filter((x) => x.usedFor.some((u) => u.purpose === purpose && u.language === l))} />)}
          <a className="msg-headlink tp-twilio" href={TWILIO_TEMPLATES_URL} target="_blank" rel="noopener noreferrer">{t('messages.templates.edit')}</a>
          <p className="msg-help">{t('messages.templates.whatsappNote')}</p>
        </section>

        <section className="card tp-card" aria-labelledby="tp-em">
          <div className="tp-head"><h2 id="tp-em">{t('emailTemplates.card')}</h2>{country && <Badge tone={status === 'on' ? 'success' : status === 'approval' ? 'warn' : 'neutral'}>{t(`emailTemplates.status.${status}`)}</Badge>}</div>
          {emails.isPending && <p aria-busy="true">{t('common.loading')}</p>}
          {emails.isError && <Notice kind="error">{apiErrorText(emails.error, t)}</Notice>}
          {emails.data && LANGS.map((l) => (
            <div key={l} className="tp-tile">
              <span className="tp-tile-head">{t(`messages.language.${l}`)} · {t('emailTemplates.version', { n: textInUse(emails.data, purpose).version })}</span>
              <span className="tp-subject"><span>{t('emailTemplates.subject')}</span> <bdi lang={l}>{subjectOf(emails.data, purpose, l, country, reach)}</bdi></span>
            </div>
          ))}
          {emails.data && canEdit && !now.editing && <button type="button" className="primary tp-twilio" onClick={edit}>{t(hasDraft ? 'emailTemplates.editDraft' : 'emailTemplates.edit')}</button>}
          <p className="msg-help">{t('emailTemplates.where')}</p>
        </section>
      </div>

      {emails.data && <EmailEditor key={purpose} purpose={purpose} versions={emails.data} countryId={countryId} country={country} reach={reach} canEdit={canEdit}
        work={now} onWork={change} />}

      <section className="card tp-card" aria-labelledby="tp-fills">
        <h2 id="tp-fills">{t('emailTemplates.fills.title')}</h2>
        <p className="msg-help">{t('emailTemplates.fills.help')}</p>
        <dl className="tp-fills">
          {EMAIL_DETAILS[purpose].map(([key, mark]) => <div key={key}><dt>{mark ? <Ltr>{`{${mark}}`}</Ltr> : t('emailTemplates.fills.placed')}</dt><dd>{t(`emailTemplates.fills.${key}`)}</dd></div>)}
        </dl>
      </section>

      {unused.length > 0 && (
        <details className="card tp-card tp-unused">
          <summary>{t('messages.templates.unused', { count: unused.length })}</summary>
          <ul>{unused.map((x) => <li key={x.contentSid}><Ltr>{x.name}</Ltr> · {t(`messages.language.${x.language.slice(0, 2)}`, { defaultValue: x.language })} · <State s={x.whatsappState} /></li>)}</ul>
        </details>
      )}
    </div>
  );
}

function State({ s }: { s: string }) {
  const { t } = useTranslation();
  return <Badge tone={stateTone(s)} compact>{t(`messages.templates.states.${s}`, { defaultValue: s })}</Badge>;
}

/** The template this country uses for the message in one language. Twilio keeps its words, so the tile names it and says whether it is approved. */
function WhatsAppTile({ lang, rows }: { lang: 'en' | 'ar'; rows: TemplateRow[] }) {
  const { t } = useTranslation();
  return (
    <div className="tp-tile">
      <span className="tp-tile-head">{t(`messages.language.${lang}`)}</span>
      {rows.length === 0 ? <span>{t('messages.templates.notChosen')}</span> : rows.map((x) => (
        <span key={x.contentSid} className="tp-wa-row"><strong><Ltr>{x.name}</Ltr></strong> <State s={x.whatsappState} /><span className="tp-id"><Ltr>{x.contentSid}</Ltr></span></span>
      ))}
    </div>
  );
}
