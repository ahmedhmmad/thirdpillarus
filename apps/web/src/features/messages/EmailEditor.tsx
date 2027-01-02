import { useDeferredValue, useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { CountryReachSettings } from '@bms/shared';
import { QR_CID, renderFamilyEmail, type FamilyEmailData } from '@bms/shared/src/messaging/family-email';
import { EMAIL_FIELDS, emailFields, emailTextProblem, ORIGINAL_EMAIL_TEXTS, type EmailKind, type EmailLang, type EmailTexts, type EmailTextVersion } from '@bms/shared/src/messaging/family-email-texts';
import { api } from '../../api/client';
import { apiErrorText } from '../../api/error-text';
import type { CountryRow } from '../../api/hooks';
import { dateText, type Lang } from '../../i18n/format';
import { Badge } from '../../ui/Badge';
import { Notice } from '../../ui/Field';
import { nameOf } from '../beneficiaries/types';
import { EmailPreview } from './EmailPreview';
import { messageHeaders } from './messages-api';

/** Each email in the order of the mockup, with what the system fills in: its text, and the {name} a field can use (none = it has its own place). */
export const EMAIL_DETAILS = {
  invitation: [['invitedName'], ['country', 'country'], ['applyLink'], ['expires', 'expires'], ['phone', 'phone']],
  application_received: [['name'], ['reference', 'reference'], ['uploadLine'], ['phone']],
  approval_digital_id: [['name'], ['familyId'], ['idLink'], ['programs'], ['covers'], ['next'], ['phone']],
  distribution_reminder: [['name'], ['date', 'date'], ['program'], ['when'], ['place'], ['phone', 'phone']],
  waiting_list: [['name'], ['waitingPrograms', 'programs'], ['phone', 'phone']],
  not_approved: [['name'], ['phone', 'phone']],
  additional_document: [['name'], ['count', 'count'], ['documents'], ['uploadLink'], ['phone', 'phone']],
  custom: [['person'], ['phone', 'phone']],
} as const satisfies Record<EmailKind, ReadonlyArray<readonly [string, string?]>>;
const LANGS = ['en', 'ar'] as const;
const PATH = '/api/messaging/email-texts';

/** One email of the page. `key` names it in the API: the purpose of an automatic one, the id of one staff send by hand. */
export interface Mail { key: string; kind: EmailKind; name: string }
const isOf = (v: EmailTextVersion, mail: Mail): boolean => (v.templateId ?? v.purpose) === mail.key;
export const draftOf = (all: EmailTextVersion[], mail: Mail): EmailTextVersion | undefined => all.find((v) => isOf(v, mail) && v.version === null);

/** What a person is doing with one email. The page keeps it, so looking at another email loses nothing. `typed`: null = nothing since the last save. */
export interface EmailWork { editing: boolean; typed: EmailTexts | null }
export const NO_WORK: EmailWork = { editing: false, typed: null };

export const useEmailTexts = (countryId: string) =>
  useQuery({ queryKey: ['email-texts'], queryFn: () => api<EmailTextVersion[]>(PATH, { headers: messageHeaders(countryId) }), retry: false });

/** A saved text with the original words for a field it does not have. */
const whole = (purpose: EmailKind, x: EmailTexts): EmailTexts => {
  const o = ORIGINAL_EMAIL_TEXTS[purpose];
  return { en: { ...o.en, ...x.en }, ar: { ...o.ar, ...x.ar } };
};
/** Version 1 of an automatic email is its original text, so the saved ones begin at 2; an email made here has no original and begins at 1. */
const shownVersion = (mail: Mail, v: EmailTextVersion): number => v.version! - (mail.kind === 'custom' ? 1 : 0);
/** `version` null: an email made here that has no text in use yet. */
export function textInUse(all: EmailTextVersion[], mail: Mail): { version: number | null; texts: EmailTexts } {
  const v = all.filter((x) => isOf(x, mail) && x.version !== null).sort((a, b) => b.version! - a.version!)[0];
  return v ? { version: shownVersion(mail, v), texts: whole(mail.kind, v.texts) } : { version: mail.kind === 'custom' ? null : 1, texts: ORIGINAL_EMAIL_TEXTS[mail.kind] };
}

/** An invented family, in the language of the email. */
const sample = (lang: EmailLang, country: CountryRow | undefined): FamilyEmailData => {
  const n = (en: string, ar: string) => ({ en, ar });
  const pick = (en: string, ar: string) => (lang === 'ar' ? ar : en);
  return {
    name: n('Fatima Hasan', 'فاطمة حسن'), householdId: '0a1b2c3d', familyId: `TP-${country?.code ?? 'EG'}-00000`,
    programs: [n('Orphan Sponsorship', 'كفالة الأيتام')], covers: [n('Omar', 'عمر'), n('Maryam', 'مريم')],
    documents: [n('Proof of address', 'إثبات السكن'), n('Birth certificate', 'شهادة ميلاد')],
    distribution: { name: n('Winter Food Parcels', 'طرود غذائية شتوية'), date: '2027-01-14', start: '10:00', end: '14:00', place: pick('Third Pillar office', 'مكتب ثيرد بيلر'), address: pick('Office address', 'عنوان المكتب'), mapUrl: 'https://example.org/map' },
    invitation: { name: pick('Fatima', 'فاطمة'), country: n(country?.nameEn ?? '', country?.nameAr ?? ''), expires: '2027-01-13' },
  };
};
const draw = (purpose: EmailKind, lang: EmailLang, texts: EmailTexts, country: CountryRow | undefined, contact: CountryReachSettings) =>
  renderFamilyEmail({ purpose, language: lang, texts: texts[lang], data: sample(lang, country), link: 'https://example.org/', stopLink: 'https://example.org/', baseUrl: window.location.origin, contact });
export const subjectOf = (all: EmailTextVersion[], mail: Mail, lang: EmailLang, country: CountryRow | undefined, contact: CountryReachSettings): string =>
  draw(mail.kind, lang, textInUse(all, mail).texts, country, contact).subject;

/**
 * One email as a family sees it, in both languages, and (for a System Admin) its fields beside it. Saving keeps a draft; "Start using this text"
 * makes the saved draft the text of the next email. The greeting, the links, the ID card and the footer are the system's.
 */
export function EmailEditor({ mail, versions, countryId, country, reach, canEdit, work, onWork }: {
  mail: Mail; versions: EmailTextVersion[]; countryId: string; country: CountryRow | undefined; reach: CountryReachSettings; canEdit: boolean; work: EmailWork; onWork: (change: (now: EmailWork) => EmailWork) => void;
}) {
  const { t, i18n } = useTranslation();
  const ui = (i18n.language === 'ar' ? 'ar' : 'en') as Lang;
  const qc = useQueryClient();
  const { editing, typed } = work;
  const purpose = mail.kind;
  const setEditing = (on: boolean) => onWork((w) => ({ ...w, editing: on }));
  const setTyped = (next: EmailTexts | null) => onWork((w) => ({ ...w, typed: next }));
  const [tried, setTried] = useState(false);
  const qr = useExampleQr();
  const inUse = textInUse(versions, mail);
  const draft = draftOf(versions, mail);
  const texts = typed ?? (draft ? whole(purpose, draft.texts) : inUse.texts);
  const shown = useDeferredValue(editing || inUse.version === null ? texts : inUse.texts);
  const headers = messageHeaders(countryId);
  // the list staff choose from carries the text in use
  const reload = () => Promise.all([qc.invalidateQueries({ queryKey: ['email-texts'] }), qc.invalidateQueries({ queryKey: ['email-templates'] })]);

  const save = useMutation({
    mutationFn: (x: EmailTexts) => api(`${PATH}/${mail.key}/draft`, { method: 'PUT', json: x, headers }),
    // what was typed while the save was on its way stays, as an unsaved change
    onSuccess: async (_, saved) => { await reload(); onWork((w) => (w.typed === saved ? { ...w, typed: null } : w)); setTried(false); },
  });
  const use = useMutation({
    mutationFn: (editedAt: string) => api<EmailTextVersion>(`${PATH}/${mail.key}/approve`, { json: { editedAt }, headers }),
    onSuccess: async () => { await reload(); setEditing(false); },
    onError: reload, // the draft may be another one now
  });
  const change = (next: EmailTexts) => { setTyped(next); save.reset(); use.reset(); };
  const problems = LANGS.some((l) => emailFields(purpose).some((f) => emailTextProblem(purpose, f, texts[l][f] ?? '')));
  const day = (iso: string) => dateText(new Date(iso), ui, undefined, true);
  const old = versions.filter((v) => isOf(v, mail) && v.version !== null);

  return (
    <section className="card tp-card" aria-labelledby="tp-email">
      <h2 id="tp-email" tabIndex={-1}>{t('emailTemplates.email', { name: mail.name })}</h2>
      <p className="msg-help">{t(purpose === 'custom' ? 'emailTemplates.own.intro' : 'emailTemplates.intro')}</p>
      {!editing && canEdit && draft && <p className="msg-help tp-draft">{t(inUse.version === null ? 'emailTemplates.own.draftWaits' : 'emailTemplates.draftWaits', { name: nameOf(draft.editedByName, ui), date: day(draft.editedAt) })}</p>}
      {use.isSuccess && !editing && <Notice kind="ok">{t('emailTemplates.nowUsed', { n: inUse.version ?? 1 })}</Notice>}
      {editing && <p className="msg-help">{t('emailTemplates.rules', { mark: '{phone}', example: t('emailTemplates.example', { mark: '{phone}' }) })}</p>}

      <form noValidate className="tp-form" aria-label={t('emailTemplates.edit')} onSubmit={(e) => { e.preventDefault(); setTried(true); if (!problems) save.mutate(texts); }}>
        <div className="tp-mails">
          {LANGS.map((lang) => {
            const drawn = draw(purpose, lang, shown, country, reach);
            return (
              <div key={lang} className="tp-mail">
                <h3>{t(`messages.language.${lang}`)}</h3>
                {editing && emailFields(purpose).map((f) => (
                  <TextField key={f} purpose={purpose} lang={lang} field={f} value={texts[lang][f] ?? ''} tried={tried} onChange={(v) => change({ ...texts, [lang]: { ...texts[lang], [f]: v } })} />
                ))}
                {editing && <span className="tp-tile-head">{t('emailTemplates.looks')}</span>}
                <p className="tp-subject"><span>{t('emailTemplates.subject')}</span> <bdi lang={lang}>{drawn.subject}</bdi></p>
                <EmailPreview html={drawn.html.replace(`cid:${QR_CID}`, qr)} title={t('emailTemplates.preview', { name: mail.name, language: t(`messages.language.${lang}`) })} />
              </div>
            );
          })}
        </div>
        {editing && (
          <div className="tp-actions">
            {tried && problems && <Notice kind="error">{t('emailTemplates.fix')}</Notice>}
            {save.isError && <Notice kind="error">{apiErrorText(save.error, t)}</Notice>}
            {use.isError && <Notice kind="error">{apiErrorText(use.error, t)}</Notice>}
            {save.isSuccess && !typed && <Notice kind="ok">{t('emailTemplates.saved')}</Notice>}
            <p className="msg-help">{t(draft && !typed ? 'emailTemplates.useHelp' : 'emailTemplates.saveFirst')}</p>
            <div className="msg-actions">
              <button type="submit" className={draft && !typed ? 'neutral' : undefined} disabled={save.isPending}>{t('emailTemplates.save')}</button>
              <button type="button" disabled={!draft || typed !== null || use.isPending} onClick={() => use.mutate(draft!.editedAt)}>{t('emailTemplates.use')}</button>
              <button type="button" className="neutral" onClick={() => { setEditing(false); setTyped(null); setTried(false); save.reset(); use.reset(); }}>{t(typed ? 'emailTemplates.closeUnsaved' : 'emailTemplates.close')}</button>
            </div>
          </div>
        )}
      </form>

      {old.length + (purpose === 'custom' ? 0 : 1) > 0 && <details className="tp-history">
        <summary>{t('emailTemplates.history', { count: old.length + (purpose === 'custom' ? 0 : 1) })}</summary>
        <ul>
          {[...old.map((v) => ({ n: shownVersion(mail, v), texts: whole(purpose, v.texts), note: t('emailTemplates.usedFrom', { date: day(v.inUseFrom!), name: nameOf(v.approvedByName, ui) }) })),
            ...(purpose === 'custom' ? [] : [{ n: 1, texts: ORIGINAL_EMAIL_TEXTS[purpose], note: t('emailTemplates.original') }])].map((v) => (
            <li key={v.n}>
              <span><strong>{t('emailTemplates.version', { n: v.n })}</strong> {v.n === inUse.version && <Badge tone="info" compact>{t('emailTemplates.inUse')}</Badge>} {v.note}</span>
              {canEdit && v.n !== inUse.version && <button type="button" className="neutral compact" onClick={() => { change(v.texts); setEditing(true); }}>{t('emailTemplates.load', { n: v.n })}</button>}
            </li>
          ))}
        </ul>
      </details>}
    </section>
  );
}

function TextField({ purpose, lang, field, value, tried, onChange }: { purpose: EmailKind; lang: EmailLang; field: string; value: string; tried: boolean; onChange: (v: string) => void }) {
  const { t } = useTranslation();
  const rule = EMAIL_FIELDS[purpose][field]!;
  const p = emailTextProblem(purpose, field, value);
  // an empty field is only wrong once the person tried to save
  const wrong = p && (tried || p.kind !== 'required') ? p : null;
  const id = `tp-${field}-${lang}`;
  const described = [rule.fills && `${id}-can`, wrong && `${id}-err`].filter(Boolean).join(' ');
  const common = { id, lang, dir: lang === 'ar' ? 'rtl' : 'ltr', value, ...(wrong ? { 'aria-invalid': true as const } : {}), ...(described ? { 'aria-describedby': described } : {}) };
  return (
    <div className="field">
      <label className="label" htmlFor={id}>{t(`emailTemplates.f.${field}`)}</label>
      {rule.long ? <textarea {...common} rows={Math.min(8, Math.max(2, Math.ceil(value.length / 48) + value.split('\n').length - 1))} onChange={(e) => onChange(e.target.value)} />
        : <input type="text" {...common} onChange={(e) => onChange(e.target.value)} />}
      {rule.fills && <span id={`${id}-can`} className="tp-can">{t('emailTemplates.can', { marks: rule.fills.map((m) => `\u2066{${m}}\u2069`).join(' ') })}</span>}
      {wrong && <span id={`${id}-err`} role="alert" className="field-error">{t(`emailTemplates.err.${wrong.kind}`, { mark: wrong.mark ? `\u2066${wrong.mark}\u2069` : '{phone}' })}</span>}
    </div>
  );
}

/** A code that opens nothing, drawn like the real one. */
function useExampleQr(): string {
  const [qr, setQr] = useState('');
  useEffect(() => {
    let live = true;
    void import('qrcode').then(({ default: QRCode }) => QRCode.toDataURL('EXAMPLE', { width: 336, margin: 1, color: { dark: '#02155A', light: '#FFFFFF' } })).then((d) => { if (live) setQr(d); }, () => undefined);
    return () => { live = false; };
  }, []);
  return qr;
}
