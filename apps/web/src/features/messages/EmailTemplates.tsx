import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { CountryReachSettingsSchema, familyEmailOn, type MessagePurpose } from '@bms/shared';
import { QR_CID, renderFamilyEmail, type FamilyEmailData } from '@bms/shared/src/messaging/family-email';
import { useCountries, type CountryRow } from '../../api/hooks';
import { Badge } from '../../ui/Badge';

/** The emails in the order a family meets them, each with what the system fills in. */
const EMAILS = {
  invitation: ['invitedName', 'country', 'applyLink', 'expires', 'phone'],
  application_received: ['name', 'reference', 'uploadLine', 'phone'],
  approval_digital_id: ['name', 'familyId', 'idLink', 'programs', 'covers', 'next', 'phone'],
  distribution_reminder: ['name', 'program', 'when', 'place', 'phone'],
  additional_document: ['name', 'documents', 'uploadLink', 'phone'],
  waiting_list: ['name', 'waitingPrograms', 'phone'],
  not_approved: ['name', 'phone'],
} as const satisfies Record<MessagePurpose, readonly string[]>;
const PURPOSES = Object.keys(EMAILS) as MessagePurpose[];
const LANGS = ['en', 'ar'] as const;
type Lang = (typeof LANGS)[number];

/** An invented family, in the language of the email. */
const sample = (lang: Lang, country: CountryRow | undefined): FamilyEmailData => {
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

/**
 * The family emails as they are sent: drawn by the code that sends them (TemplateEditor.dc.html, "Email"). Read-only: the wording is approved
 * text in the system, not a setting.
 */
export function EmailTemplates({ countryId }: { countryId: string }) {
  const { t } = useTranslation();
  const [purpose, setPurpose] = useState<MessagePurpose>('invitation');
  const [qr, setQr] = useState('');
  useEffect(() => {
    let live = true;
    // a code that opens nothing, drawn like the real one
    void import('qrcode').then(({ default: QRCode }) => QRCode.toDataURL('EXAMPLE', { width: 336, margin: 1, color: { dark: '#02155A', light: '#FFFFFF' } })).then((d) => { if (live) setQr(d); }, () => undefined);
    return () => { live = false; };
  }, []);
  const country = useCountries().data?.items.find((c) => c.id === countryId);
  const reach = useMemo(() => {
    const r = CountryReachSettingsSchema.safeParse(country?.settings ?? {});
    return r.success ? r.data : CountryReachSettingsSchema.parse({});
  }, [country]);
  const status = !reach.familyEmailAllowed ? 'off' : familyEmailOn(reach, purpose) ? 'on' : 'approval';
  return (
    <section className="msg-stack" aria-labelledby="msg-emails">
      <div className="msg-head">
        <h2 id="msg-emails">{t('messages.templates.email.title')}</h2>
        {country && <Badge tone={status === 'on' ? 'success' : status === 'approval' ? 'warn' : 'neutral'} compact>{t(`messages.templates.email.status.${status}`)}</Badge>}
      </div>
      <p className="msg-help">{t('messages.templates.email.help')}</p>
      <div role="group" aria-label={t('messages.templates.email.choose')} className="msg-mail-pick">
        {PURPOSES.map((p) => <button key={p} type="button" className="pill" aria-pressed={p === purpose} onClick={() => setPurpose(p)}>{t(`messages.purpose.${p}`)}</button>)}
      </div>
      <div className="msg-mails">
        {LANGS.map((lang) => {
          const mail = renderFamilyEmail({ purpose, language: lang, data: sample(lang, country), link: 'https://example.org/', stopLink: 'https://example.org/', baseUrl: window.location.origin, contact: reach });
          return (
            <article key={lang} className="card msg-mail">
              <h3>{t(`messages.language.${lang}`)}</h3>
              <p className="msg-mail-subject"><span>{t('messages.templates.email.subject')}</span> <bdi lang={lang}>{mail.subject}</bdi></p>
              <Preview html={mail.html.replace(`cid:${QR_CID}`, qr)} title={t('messages.templates.email.preview', { name: t(`messages.purpose.${purpose}`), language: t(`messages.language.${lang}`) })} />
            </article>
          );
        })}
      </div>
      <div className="card msg-fills">
        <h3>{t('messages.templates.fills.title')}</h3>
        <ul>{EMAILS[purpose].map((k) => <li key={k}>{t(`messages.templates.fills.${k}`)}</li>)}</ul>
      </div>
      <p className="msg-help">{t('messages.templates.email.where')}</p>
      <p className="msg-help">{t('messages.templates.email.change')}</p>
    </section>
  );
}

/** The email in a frame of its own, so that neither page styles the other; no scripts, and its links lead nowhere. As tall as the email. */
function Preview({ html, title }: { html: string; title: string }) {
  const ref = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(640);
  const measure = () => {
    const tall = ref.current?.contentDocument?.body?.firstElementChild?.getBoundingClientRect().height;
    if (tall) setHeight(Math.ceil(tall));
  };
  useEffect(() => {
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, []);
  return <iframe ref={ref} className="msg-mail-frame" title={title} sandbox="allow-same-origin" srcDoc={html.replace(/ href="[^"]*"/g, '')} style={{ blockSize: height }} onLoad={measure} />;
}
