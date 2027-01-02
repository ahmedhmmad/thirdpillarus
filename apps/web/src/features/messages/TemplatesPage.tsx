import { useMemo, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { CountryReachSettingsSchema, familyEmailOn, MESSAGE_PURPOSES } from '@bms/shared';
import type { EmailTemplate } from '@bms/shared/src/messaging/family-email-texts';
import { api } from '../../api/client';
import { apiErrorText } from '../../api/error-text';
import { useCountries } from '../../api/hooks';
import { Badge, type Tone } from '../../ui/Badge';
import { Notice } from '../../ui/Field';
import { Ltr } from '../../ui/Ltr';
import { draftOf, EmailEditor, EMAIL_DETAILS, type Mail, NO_WORK, type EmailWork, subjectOf, textInUse, useEmailTexts } from './EmailEditor';
import { EmailTemplateName } from './EmailTemplateName';
import { TEMPLATES_PATH, useEmailTemplates } from './email-templates-api';
import { messageHeaders, TWILIO_TEMPLATES_URL, useTemplates, type TemplateRow } from './messages-api';

const stateTone = (s: string): Tone => (s === 'approved' ? 'success' : s === 'pending' ? 'warn' : s === 'rejected' || s === 'missing' || s === 'disabled' ? 'danger' : 'neutral');
const LANGS = ['en', 'ar'] as const;
/** In the mockup's order. */
const ORDER = (Object.keys(EMAIL_DETAILS) as Array<keyof typeof EMAIL_DETAILS>).filter((k): k is (typeof MESSAGE_PURPOSES)[number] => k !== 'custom');

/**
 * Message templates (TemplateEditor.dc.html): choose a message; its WhatsApp template and its email stand side by side, each in its own card.
 * WhatsApp wording is edited in Twilio. Email wording is edited here (owner, 2027-01-02; the mockup still sends it to the developer).
 * Below them, the emails a System Admin made here: email only, and staff send them by hand from a family's page.
 */
export function TemplatesPage({ countryId, canEdit }: { countryId: string; canEdit: boolean }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [key, setKey] = useState<string>('invitation');
  const [work, setWork] = useState<Record<string, EmailWork | undefined>>({});
  /** The name form: for a new email, or for the one shown. */
  const [naming, setNaming] = useState<'new' | 'rename' | null>(null);
  const own = useEmailTemplates(countryId);
  const wa = useTemplates(countryId, true);
  const emails = useEmailTexts(countryId);
  const country = useCountries().data?.items.find((c) => c.id === countryId);
  const reach = useMemo(() => {
    const r = CountryReachSettingsSchema.safeParse(country?.settings ?? {});
    return r.success ? r.data : CountryReachSettingsSchema.parse({});
  }, [country]);
  const made = own.data?.find((x) => x.id === key);
  const mail: Mail = made ? { key, kind: 'custom', name: made.name } : { key, kind: ORDER.find((p) => p === key) ?? 'custom', name: ORDER.some((p) => p === key) ? t(`messages.purpose.${key}`) : '' };
  const purpose = mail.kind;
  const status = !reach.familyEmailAllowed ? 'off' : !familyEmailOn(reach, purpose) ? 'approval' : made && textInUse(emails.data ?? [], mail).version === null ? 'noText' : made?.hidden ? 'hidden' : 'on';
  const now = work[key] ?? NO_WORK;
  const pick = (k: string) => { setKey(k); setNaming(null); hide.reset(); };
  const hide = useMutation({
    mutationFn: (x: EmailTemplate) => api(`${TEMPLATES_PATH}/${x.id}`, { method: 'PATCH', json: { name: x.name, hidden: !x.hidden }, headers: messageHeaders(countryId) }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['email-templates'] }),
  });
  const change = (f: (w: EmailWork) => EmailWork) => setWork((all) => ({ ...all, [key]: f(all[key] ?? NO_WORK) }));
  const hasDraft = now.typed !== null || draftOf(emails.data ?? [], mail) !== undefined;
  // the fields are further down the page: go there
  const edit = () => { change((w) => ({ ...w, editing: true })); const h = document.getElementById('tp-email'); h?.scrollIntoView?.(); h?.focus({ preventScroll: true }); };
  const inUse = emails.data && textInUse(emails.data, mail);
  const unused = (wa.data ?? []).filter((x) => x.usedFor.length === 0);

  return (
    <div className="tp-page">
      <div role="group" aria-label={t('emailTemplates.choose')} className="tp-pick">
        {ORDER.map((p) => <button key={p} type="button" className="pill" aria-pressed={p === key} onClick={() => pick(p)}>{t(`messages.purpose.${p}`)}</button>)}
      </div>
      {own.isError && <Notice kind="error">{apiErrorText(own.error, t)}</Notice>}
      {own.data && (canEdit || own.data.length > 0) && (
        <div role="group" aria-label={t('emailTemplates.own.title')} className="tp-pick">
          <span className="tp-pick-label" aria-hidden="true">{t('emailTemplates.own.title')}</span>
          {[...own.data].sort((a, b) => Number(a.hidden) - Number(b.hidden)).map((x) => (
            <button key={x.id} type="button" className="pill" aria-pressed={x.id === key} onClick={() => pick(x.id)}><bdi>{x.name}</bdi>{x.hidden && ` · ${t('emailTemplates.status.hidden')}`}</button>
          ))}
          {canEdit && <button type="button" className="neutral" onClick={() => setNaming('new')}>{t('emailTemplates.own.new')}</button>}
        </div>
      )}
      {naming && (naming === 'new' || made) && <EmailTemplateName key={naming} template={naming === 'new' ? null : made!} countryId={countryId} onCancel={() => setNaming(null)}
        onDone={(id) => { if (naming === 'new') setWork((all) => ({ ...all, [id]: { ...NO_WORK, editing: true } })); pick(id); }} />}

      <div className="tp-cards">
        {purpose !== 'custom' && <section className="card tp-card" aria-labelledby="tp-wa">
          <h2 id="tp-wa">{t('messages.templates.whatsapp')}</h2>
          {wa.isPending && <p aria-busy="true">{t('common.loading')}</p>}
          {wa.isError && <Notice kind="error">{apiErrorText(wa.error, t)}</Notice>}
          {wa.data && LANGS.map((l) => <WhatsAppTile key={l} lang={l} rows={wa.data.filter((x) => x.usedFor.some((u) => u.purpose === purpose && u.language === l))} />)}
          <a className="msg-headlink tp-twilio" href={TWILIO_TEMPLATES_URL} target="_blank" rel="noopener noreferrer">{t('messages.templates.edit')}</a>
          <p className="msg-help">{t('messages.templates.whatsappNote')}</p>
        </section>}

        <section className="card tp-card" aria-labelledby="tp-em">
          <div className="tp-head"><h2 id="tp-em">{t('emailTemplates.card')}</h2>{country && <Badge tone={status === 'on' ? 'success' : status === 'approval' || status === 'noText' ? 'warn' : 'neutral'}>{t(`emailTemplates.status.${status}`)}</Badge>}</div>
          {emails.isPending && <p aria-busy="true">{t('common.loading')}</p>}
          {emails.isError && <Notice kind="error">{apiErrorText(emails.error, t)}</Notice>}
          {emails.data && LANGS.map((l) => (
            <div key={l} className="tp-tile">
              <span className="tp-tile-head">{t(`messages.language.${l}`)} · {inUse?.version ? t('emailTemplates.version', { n: inUse.version }) : t('emailTemplates.status.noText')}</span>
              {inUse?.version && <span className="tp-subject"><span>{t('emailTemplates.subject')}</span> <bdi lang={l}>{subjectOf(emails.data, mail, l, country, reach)}</bdi></span>}
            </div>
          ))}
          {emails.data && canEdit && !now.editing && <button type="button" className="primary tp-twilio" onClick={edit}>{t(hasDraft ? 'emailTemplates.editDraft' : 'emailTemplates.edit')}</button>}
          {made && canEdit && (
            <div className="msg-actions">
              <button type="button" className="neutral" onClick={() => setNaming('rename')}>{t('emailTemplates.own.rename')}</button>
              <button type="button" className="neutral" disabled={hide.isPending} onClick={() => hide.mutate(made)}>{t(made.hidden ? 'emailTemplates.own.show' : 'emailTemplates.own.hide')}</button>
            </div>
          )}
          {hide.isError && <Notice kind="error">{apiErrorText(hide.error, t)}</Notice>}
          {made && <p className="msg-help">{t('emailTemplates.own.how')}</p>}
          <p className="msg-help">{t('emailTemplates.where')}</p>
        </section>
      </div>

      {emails.data && <EmailEditor key={key} mail={mail} versions={emails.data} countryId={countryId} country={country} reach={reach} canEdit={canEdit}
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
