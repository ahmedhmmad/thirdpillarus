import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { CountryReachSettingsSchema, familyEmailOn, type MessagePurpose } from '@bms/shared';
import { QR_CID, renderFamilyEmail, type FamilyEmailData } from '@bms/shared/src/messaging/family-email';
import { nameFor, useCountries, type CountryRow } from '../../api/hooks';
import { useWorkspace } from '../../app/workspace';
import { WorkspaceGate } from '../../app/WorkspaceGate';
import { screenCountry } from '../../app/workspace-model';
import { Badge } from '../../ui/Badge';
import { PageHeader } from '../../ui/PageHeader';
import { useMe } from '../auth/me';
import './email-templates.css';

/** Who may open the page: the people who see messages, and those who set messaging up. */
export const EMAIL_TEMPLATE_PERMISSIONS = ['messages', 'messaging_settings'] as const;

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
 * Email templates: the family emails as they are sent, drawn by the code that sends them. Apart from Messages, which is WhatsApp and SMS
 * (owner, 2027-01-02; TemplateEditor.dc.html has both on one page). Read-only: the wording is approved text in the system, not a setting.
 */
export function EmailTemplatesPage() {
  const { t } = useTranslation();
  const me = useMe().data;
  const allowed = (me?.countries ?? []).filter((c) => EMAIL_TEMPLATE_PERMISSIONS.some((p) => c.permissions.includes(p)));
  const at = screenCountry(useWorkspace().value, allowed);
  if (at.kind !== 'ok') return <WorkspaceGate className="page em-page" eyebrow={t('emailTemplates.eyebrow')} title={t('emailTemplates.title')} kind={at.kind} />;
  return <Screen countryId={at.country.countryId} />;
}

function Screen({ countryId }: { countryId: string }) {
  const { t, i18n } = useTranslation();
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
    <section className="page em-page">
      <PageHeader eyebrow={country ? `${t('emailTemplates.eyebrow')} · ${nameFor(country, i18n.language)}` : t('emailTemplates.eyebrow')} title={t('emailTemplates.title')} subtitle={t('emailTemplates.intro')}
        actions={country && <Badge tone={status === 'on' ? 'success' : status === 'approval' ? 'warn' : 'neutral'} >{t(`emailTemplates.status.${status}`)}</Badge>} />
      <div role="group" aria-label={t('emailTemplates.choose')} className="em-pick">
        {PURPOSES.map((p) => <button key={p} type="button" className="pill" aria-pressed={p === purpose} onClick={() => setPurpose(p)}>{t(`messages.purpose.${p}`)}</button>)}
      </div>
      <div className="em-mails">
        {LANGS.map((lang) => {
          const mail = renderFamilyEmail({ purpose, language: lang, data: sample(lang, country), link: 'https://example.org/', stopLink: 'https://example.org/', baseUrl: window.location.origin, contact: reach });
          return (
            <article key={lang} className="card em-mail">
              <h2>{t(`messages.language.${lang}`)}</h2>
              <p className="em-subject"><span>{t('emailTemplates.subject')}</span> <bdi lang={lang}>{mail.subject}</bdi></p>
              <Preview html={mail.html.replace(`cid:${QR_CID}`, qr)} title={t('emailTemplates.preview', { name: t(`messages.purpose.${purpose}`), language: t(`messages.language.${lang}`) })} />
            </article>
          );
        })}
      </div>
      <div className="card em-fills">
        <h2>{t('emailTemplates.fills.title')}</h2>
        <ul>{EMAILS[purpose].map((k) => <li key={k}>{t(`emailTemplates.fills.${k}`)}</li>)}</ul>
      </div>
      <p className="em-help">{t('emailTemplates.where')}</p>
      <p className="em-help">{t('emailTemplates.change')}</p>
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
  return <iframe ref={ref} className="em-frame" title={title} sandbox="allow-same-origin" srcDoc={html.replace(/ href="[^"]*"/g, '')} style={{ blockSize: height }} onLoad={measure} />;
}
