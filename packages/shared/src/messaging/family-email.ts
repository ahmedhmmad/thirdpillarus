import type { MessagePurpose } from '../schemas/messaging';

/**
 * The seven family emails, word for word and as pictured in the owner's document "Email notifications – content for approval" (2026-12-30): a navy
 * header with the logo and the kind of message, a white card, tan buttons and the footer; tables, 600 px, right to left in Arabic, and readable
 * with images blocked. Shared, because the worker sends them and the Message templates page shows them; imported by path, not from the index. A contact detail the country has not filled in leaves its words out. The link is passed in by the worker and
 * is never stored. Nothing sensitive: no ID number, zakat status, income, medical information or photo.
 */
type Lang = 'ar' | 'en';
interface Name { ar: string | null; en: string | null }

export interface EmailContact { helpline: string; postalAddress: string; contactEmail: string; privacyUrl: string; termsUrl: string }

/** What app.family_email (0124) returns for one outbox row. */
export interface FamilyEmailData {
  name?: Name;
  householdId?: string;
  familyId?: string | null;
  programs?: Name[];
  covers?: Name[];
  documents?: Name[];
  distribution?: { name: Name; date?: string; start?: string; end?: string; place?: string; address?: string; mapUrl?: string };
  invitation?: { name: string; country: Name; expires: string };
}

export interface FamilyEmailInput {
  purpose: MessagePurpose;
  language: Lang;
  data: FamilyEmailData;
  /** The private link of the message, '' when it has none. */
  link: string;
  contact: EmailContact;
  /** The page that stops these emails: in the footer of every one. */
  stopLink: string;
  /** The app's public address: the logo is loaded from there. */
  baseUrl: string;
}

/** `qr`: the code to draw and attach inline as QR_CID; null for every email but the approval. */
export interface RenderedFamilyEmail { subject: string; html: string; text: string; qr: string | null }

export const QR_CID = 'family-id-qr';

type Block =
  /** `bold`: a part of the text in bold (navy with `navy`); `muted`: small and grey; `link`: what ends the text, a named link (its address in plain text). */
  | { kind: 'text'; lines: string[]; bold?: string; navy?: boolean; muted?: boolean; link?: { label: string; href: string } }
  | { kind: 'reference'; label: string; code: string; keep: string; text: string }
  | { kind: 'list'; items: string[] }
  | { kind: 'button'; label: string; href: string }
  | { kind: 'card'; name: string; id: string; href: string }
  | { kind: 'rows'; rows: Array<[string, string]> }
  | { kind: 'distribution'; title: string; when: string; where: string[]; map: string; bring: string };

type TextBlock = Extract<Block, { kind: 'text' }>;

const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
/** Keeps a phone number, code or address in its own direction inside Arabic text. */
const ltr = (s: string): string => `\u2066${s}\u2069`;
/** Text a person typed, in its own direction: an English address inside an Arabic line keeps its order. */
const own = (s: string): string => `\u2068${s}\u2069`;
/** A phone number never breaks over two lines. */
const tel = (s: string): string => ltr(s.replace(/\s+/g, '\u00a0'));
const https = (s: string | undefined): string => (s && /^https:\/\//.test(s) ? s : '');

/** The reference the family was shown when it applied (the page and staff use the same code). */
const referenceOf = (householdId: string): string => `TP-${householdId.replace(/-/g, '').slice(0, 8).toUpperCase()}`;

/** "13 Jan 2027", "13 يناير 2027". */
const shortDate = (iso: string, lang: Lang): string =>
  new Intl.DateTimeFormat(lang === 'ar' ? 'ar-u-nu-latn' : 'en-GB', { day: 'numeric', month: lang === 'ar' ? 'long' : 'short', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${iso}T00:00:00Z`));

/** The words that begin a first name of two words: half of "عبد الرحمن" is not a name. */
const NAME_START = /^(عبد|أبو|ابو|أم|ام|abd|abdul|abdel|abdal|abu|umm|um)$/i;
const firstName = (full: string): string => {
  const words = full.trim().split(/\s+/);
  return words.slice(0, NAME_START.test(words[0] ?? '') ? 2 : 1).join(' ');
};

/** "Wed 16 Dec 2026", "الأربعاء 16 ديسمبر 2026": Latin digits in both. */
function dayDate(iso: string, lang: Lang): string {
  const f = new Intl.DateTimeFormat(lang === 'ar' ? 'ar-u-nu-latn' : 'en-GB', { weekday: lang === 'ar' ? 'long' : 'short', day: 'numeric', month: lang === 'ar' ? 'long' : 'short', year: 'numeric', timeZone: 'UTC' });
  const p = Object.fromEntries(f.formatToParts(new Date(`${iso}T00:00:00Z`)).map((x) => [x.type, x.value]));
  return `${p.weekday} ${p.day} ${p.month} ${p.year}`;
}

const LABELS = {
  en: { card: 'FAMILY ID CARD', familyId: 'Family ID', familyIdLabel: 'FAMILY ID', show: 'Show this code to staff at distributions', open: 'Open my digital ID', save: 'Save it to your phone. It works even if images in this email are blocked.',
    next: 'NEXT DISTRIBUTION', map: 'Get directions', qrAlt: 'QR code for your Family ID', org: 'Third Pillar Charity', privacy: 'Privacy Policy', terms: 'Terms & Conditions', stop: 'Unsubscribe from these emails', comma: ', ' },
  ar: { card: 'بطاقة العائلة', familyId: 'رقم العائلة', familyIdLabel: 'رقم العائلة', show: 'اعرض هذا الرمز على الموظفين عند التوزيع', open: 'فتح بطاقتي الرقمية', save: 'احفظها على هاتفك. تعمل حتى لو تم حظر الصور في هذه الرسالة.',
    next: 'التوزيع القادم', map: 'الاتجاهات', qrAlt: 'رمز QR الخاص ببطاقة العائلة', org: 'مؤسسة ثيرد بيلر', privacy: 'سياسة الخصوصية', terms: 'الشروط والأحكام', stop: 'إلغاء الاشتراك في هذه الرسائل', comma: '، ' },
} as const;

/** `label`: beside the logo. `heading`: the title of the card, where it is not the subject. */
interface Content { subject: string; label: string; heading?: string; greetName: string; blocks: Block[]; help?: boolean; note?: string }

function content(i: FamilyEmailInput): Content {
  const { language: lang, data: d, link } = i;
  const en = lang === 'en';
  const w = LABELS[lang];
  const pick = (n: Name | undefined): string => ((en ? n?.en || n?.ar : n?.ar || n?.en) ?? '').trim();
  const first = (n: Name | undefined): string => firstName(pick(n));
  const list = (ns: Name[] | undefined, f = pick): string => (ns ?? []).map(f).filter(Boolean).join(w.comma);
  const phone = i.contact.helpline.trim() ? tel(i.contact.helpline.trim()) : '';
  const call = phone ? (en ? ` or call ${phone}` : ` أو اتصلوا على ${phone}`) : '';
  const p = (...lines: string[]): TextBlock => ({ kind: 'text', lines: lines.filter(Boolean) });
  const greetName = first(d.name);

  const distribution = (): Block[] => {
    const x = d.distribution;
    if (!x) return [];
    const hours = [x.start, x.start && x.end].filter((v): v is string => !!v).map(ltr).join('–'); // in Arabic the start is on the right, as pictured
    return [
      { kind: 'distribution', title: pick(x.name), when: [x.date ? dayDate(x.date, lang) : '', hours].filter(Boolean).join(' · '), where: [x.place, x.address].filter((v): v is string => !!v).map(own), map: https(x.mapUrl),
        bring: en ? 'Please bring your National ID Card/Passport & Charity Digital ID. Only adults listed in your family can collect.'
          : 'يرجى إحضار البطاقة الوطنية/جواز السفر والبطاقة الرقمية للمؤسسة. يحق الاستلام فقط للبالغين المسجّلين في أسرتكم.' },
    ];
  };

  switch (i.purpose) {
    case 'invitation': {
      const inv = d.invitation;
      const until = inv ? shortDate(inv.expires, lang) : '';
      return {
        subject: en ? 'Apply For Assistance with Third Pillar Charity' : 'التقديم للحصول على مساعدة من مؤسسة ثيرد بيلر',
        label: en ? 'INVITATION' : 'دعوة', heading: en ? 'Apply for assistance' : 'التقديم للحصول على مساعدة',
        greetName: firstName(inv?.name ?? ''),
        blocks: en ? [
          p(`You are invited to apply for assistance from Third Pillar Charity in ${pick(inv?.country)}.`),
          p('Use your personal link to fill in the application. It takes about 15 minutes:'),
          { kind: 'button', label: 'Start my application', href: link },
          { ...p(`This link is only for your family and works until ${until}.`), muted: true },
          p(`If you have questions, message us on WhatsApp${call}.`),
        ] : [
          p(`ندعوك للتقديم للحصول على مساعدة من مؤسسة ثيرد بيلر في ${pick(inv?.country)}.`),
          p('استخدم رابطك الخاص لتعبئة الطلب، ويستغرق ذلك حوالي 15 دقيقة:'),
          { kind: 'button', label: 'ابدأ طلبي', href: link },
          { ...p(`هذا الرابط خاص بأسرتك فقط، وصالح حتى ${until}.`), muted: true },
          p(`للاستفسار راسلنا عبر واتساب${phone ? ` أو اتصل على ${phone}` : ''}.`),
        ],
      };
    }
    case 'application_received': {
      const ref = d.householdId ? referenceOf(d.householdId) : '';
      const upload: Block[] = link ? [{
        ...p(en ? 'Some documents are still needed. You can upload them here: ' : 'لا تزال بعض الوثائق مطلوبة. يمكنكم رفعها هنا: '),
        muted: true, link: { label: en ? 'Upload documents' : 'رفع الوثائق', href: link },
      }] : [];
      return {
        subject: en ? `Application Received (${ref})` : `تم استلام الطلب (${ref})`,
        label: en ? 'APPLICATION' : 'الطلب', heading: en ? 'Application received' : 'تم استلام الطلب', greetName, help: true,
        blocks: en ? [
          p('Thank you. We have received your family’s application to Third Pillar Charity.'),
          { kind: 'reference', label: 'YOUR REFERENCE NUMBER', code: ref, keep: 'Please keep it for any questions.', text: `Your reference number is ${ref}. Please keep it for any questions.` },
          p('Our team will review your application and contact you if we have any additional follow up required.'), ...upload,
        ] : [
          p('شكراً لك. استلمنا طلب أسرتك لدى مؤسسة ثيرد بيلر.'),
          { kind: 'reference', label: 'رقمك المرجعي', code: ref, keep: 'يرجى الاحتفاظ به لأي استفسار.', text: `رقمك المرجعي هو ${ltr(ref)}، يرجى الاحتفاظ به لأي استفسار.` },
          p('سيراجع فريقنا الطلب ويتواصل معكم إذا احتجنا إلى أي متابعة إضافية.'), ...upload,
        ],
      };
    }
    case 'approval_digital_id': {
      const rows: Array<[string, string]> = [[en ? 'Programs' : 'البرامج', list(d.programs)], [en ? 'Covers' : 'يشمل', list(d.covers, first)]];
      const shown = rows.filter(([, v]) => v);
      return {
        subject: en ? 'Your Application has been approved' : 'تمت الموافقة على طلبكم',
        label: en ? 'FAMILY ID' : 'بطاقة العائلة', heading: en ? 'Your application has been approved' : 'تمت الموافقة على طلبكم', greetName, help: true,
        note: en ? 'This one-time message is sent to every approved family. It contains your Family ID, so please do not forward it.'
          : 'تُرسل هذه الرسالة مرة واحدة لكل أسرة تمت الموافقة عليها. تحتوي على رقم العائلة، لذا يرجى عدم إعادة توجيهها.',
        blocks: [
          p(en ? 'We are pleased to tell you that your family’s application to Third Pillar Charity has been approved. Your Family ID is below. Please keep this email.'
            : 'يسعدنا إبلاغكم بأنه تمت الموافقة على طلب أسرتكم لدى مؤسسة ثيرد بيلر. تجدون رقم العائلة أدناه، يرجى الاحتفاظ بهذه الرسالة.'),
          { kind: 'card', name: pick(d.name), id: d.familyId?.trim() ?? '', href: link },
          ...(shown.length ? [{ kind: 'rows', rows: shown } as Block] : []),
          ...distribution(),
        ],
      };
    }
    case 'distribution_reminder': {
      const date = d.distribution?.date ? dayDate(d.distribution.date, lang) : '';
      return {
        subject: en ? `Reminder: Aid Distribution on ${date}` : `تذكير: موعد توزيع المساعدات ${date}`,
        label: en ? 'REMINDER' : 'تذكير', heading: en ? 'Reminder: aid distribution' : 'تذكير: موعد توزيع المساعدات', greetName,
        blocks: [
          p(en ? 'This is a reminder about your next distribution.' : 'هذا تذكير بموعد التوزيع القادم.'),
          ...distribution(),
          p(en ? `If you can’t come, message us on WhatsApp${call}.` : `إذا لم تتمكنوا من الحضور، راسلونا عبر واتساب${call}.`),
        ],
      };
    }
    case 'additional_document': {
      const docs = (d.documents ?? []).map(pick).filter(Boolean);
      return {
        subject: en ? 'An additional document is needed' : 'مطلوب وثيقة إضافية',
        label: en ? 'DOCUMENTS' : 'الوثائق', greetName,
        blocks: [
          p(en ? `To continue with your family’s file, we need ${docs.length} more document(s):` : `لمتابعة ملف أسرتكم، نحتاج إلى ${docs.length} وثيقة إضافية:`),
          { kind: 'list', items: docs },
          p(en ? 'Please upload them using this secure link:' : 'يرجى رفعها عبر هذا الرابط الآمن:'),
          { kind: 'button', label: en ? 'Upload documents' : 'رفع الوثائق', href: link },
          { ...p(en ? `The link works for 14 days. If you can’t get a document, reply on WhatsApp${call} and tell us why.`
            : `الرابط صالح لمدة 14 يوماً. إذا لم تتمكنوا من الحصول على وثيقة، راسلونا عبر واتساب${call} وأخبرونا بالسبب.`), muted: true },
        ],
      };
    }
    case 'waiting_list': {
      const programs = list(d.programs);
      return {
        subject: en ? 'Your application is on the waiting list' : 'طلبكم على قائمة الانتظار',
        label: en ? 'WAITING LIST' : 'قائمة الانتظار', heading: en ? 'You are on the waiting list' : 'طلبكم على قائمة الانتظار', greetName,
        blocks: en ? [
          { ...p(`Thank you for your patience. Your family’s application has been reviewed and added to the waiting list${programs ? ` for ${programs}` : ''}.`), bold: programs },
          p('We will contact you as soon as a place is available. You don’t need to apply again.'),
          p(`If your situation changes, message us on WhatsApp${call}.`),
        ] : [
          { ...p(`شكراً لصبركم. تمت مراجعة طلب أسرتكم وإضافته إلى قائمة الانتظار${programs ? ` لبرنامج ${programs}` : ''}.`), bold: programs },
          p('سنتواصل معكم فور توفّر مكان، ولا حاجة لإعادة التقديم.'),
          p(`إذا تغيّر وضعكم، راسلونا عبر واتساب${call}.`),
        ],
      };
    }
    case 'not_approved':
      return {
        subject: en ? 'An update on your application' : 'تحديث بشأن طلبكم',
        label: en ? 'APPLICATION' : 'الطلب', greetName,
        blocks: en ? [
          p('Thank you for applying to Third Pillar Charity. After reviewing your application, we are not able to approve it at this time.'),
          p(`If you have questions, please contact us on WhatsApp${call}.`),
        ] : [
          p('شكراً لتقديمكم طلباً لدى مؤسسة ثيرد بيلر. بعد مراجعة الطلب، لا يمكننا الموافقة عليه في الوقت الحالي.'),
          p(`للاستفسار، يرجى التواصل معنا عبر واتساب${phone ? ` أو الاتصال على ${phone}` : ''}.`),
        ],
      };
  }
}

export function renderFamilyEmail(i: FamilyEmailInput): RenderedFamilyEmail {
  const { language: lang, contact: k } = i;
  const en = lang === 'en';
  const w = LABELS[lang];
  const c = content(i);
  const dir = en ? 'ltr' : 'rtl';
  const align = en ? 'left' : 'right';
  const end = en ? 'right' : 'left';
  const font = en ? 'Arial, Helvetica, sans-serif' : "'Noto Naskh Arabic', Tahoma, Arial, sans-serif";
  const spacing = en ? '0.12em' : '0';

  const greeting = en ? `Assalamu alaikum wa rahmatullahi wa barakatuh${c.greetName ? ` ${c.greetName}` : ''},` : `السلام عليكم ورحمة الله وبركاته${c.greetName ? ` ${c.greetName}` : ''}،`;
  const team = en ? 'The Third Pillar Charity team' : 'فريق مؤسسة ثيرد بيلر';
  const closing: Block = { kind: 'text', bold: team, lines: en ? ['May Allah bless you and your family.', 'Wassalamu alaikum wa rahmatullahi wa barakatuh,', team] : ['بارك الله فيكم وفي أسرتكم.', 'والسلام عليكم ورحمة الله وبركاته،', team] };
  const phone = k.helpline.trim() ? tel(k.helpline.trim()) : '';
  const ask = en ? 'Need help?' : 'هل تحتاجون مساعدة؟';
  const help: Block = { kind: 'text', bold: ask, navy: true, lines: [en ? `${ask} Message us on WhatsApp${phone ? ` or call ${phone}` : ''}` : `${ask} راسلونا عبر واتساب${phone ? ` أو اتصلوا على ${phone}` : ''}`] };
  const blocks: Block[] = [{ kind: 'text', lines: [greeting] }, ...c.blocks, closing, ...(c.help ? [help] : [])];
  const base = i.baseUrl.replace(/\/+$/, '');

  const address = [w.org, k.postalAddress.trim() ? own(k.postalAddress.trim()) : '', k.contactEmail.trim() ? ltr(k.contactEmail.trim()) : ''].filter(Boolean).join(' · ');
  const legal = ([[w.privacy, https(k.privacyUrl.trim())], [w.terms, https(k.termsUrl.trim())]] as const).filter(([, url]) => url);

  const row = (inner: string, pad = '8px 28px'): string => `<tr><td style="padding:${pad};font-family:${font};font-size:16px;line-height:1.7;text-align:${align}">${inner}</td></tr>`;
  const button = (label: string, href: string): string =>
    `<a href="${esc(href)}" style="display:block;padding:14px 18px;border-radius:8px;background:#EFD3B0;color:#02155A;font-family:${font};font-size:16px;font-weight:700;text-decoration:none;text-align:center">${esc(label)}</a>`;
  const small = (s: string, colour: string): string => `<div style="font-size:12px;font-weight:700;letter-spacing:${spacing};color:${colour}">${esc(s)}</div>`;
  const textHtml = (b: TextBlock): string => {
    const all = b.lines.map(esc).join('<br>');
    const bold = b.bold ? esc(b.bold) : '';
    const at = bold ? all.lastIndexOf(bold) : -1;
    const marked = at < 0 ? all : `${all.slice(0, at)}<strong${b.navy ? ' style="color:#02155A"' : ''}>${bold}</strong>${all.slice(at + bold.length)}`;
    return b.link ? `${marked}<a href="${esc(b.link.href)}" style="color:#02155A;font-weight:700">${esc(b.link.label)}</a>` : marked;
  };
  const iconRow = (icon: 'calendar' | 'pin', colour: string, inner: string): string =>
    `<tr><td width="18" style="vertical-align:top;padding:4px 0"><img src="${esc(base)}/brand/email-${icon}.png" width="18" height="18" alt="" style="display:block"></td><td style="padding:2px 8px;font-family:${font};font-size:16px;line-height:1.4;font-weight:700;color:${colour};text-align:${align}">${inner}</td></tr>`;
  const html1 = (b: Block): string => {
    switch (b.kind) {
      case 'text':
        return b.lines.length ? row(`<div${b.muted ? ' style="font-size:14px;color:#4A5068"' : ''}>${textHtml(b)}</div>`) : '';
      case 'reference':
        return row(`<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#F7F3EC;border-radius:10px"><tr><td style="padding:14px 16px;font-family:${font};text-align:${align}">
${small(b.label, '#8A5A1F')}<div dir="ltr" style="font-family:'Courier New',monospace;font-size:20px;font-weight:700;color:#02155A;text-align:${align}">${esc(b.code)}</div></td></tr></table>`) + row(esc(b.keep));
      case 'list':
        return b.items.length ? row(`<table data-part="list" role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border:1px solid #E2DACB;border-radius:10px;border-collapse:separate">${b.items.map((x, n) =>
          `<tr><td width="12" style="padding:${n ? 0 : 10}px 0 10px;padding-${align}:16px;font-size:11px;line-height:27px;color:#C98A2E;vertical-align:top">●</td><td style="padding:${n ? 0 : 10}px 10px 10px;font-family:${font};font-size:16px;font-weight:700;text-align:${align}">${esc(x)}</td></tr>`).join('')}</table>`) : '';
      case 'button':
        return row(button(b.label, b.href));
      case 'card':
        return row(`<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#02155A;border-radius:12px"><tr><td style="padding:18px;font-family:${font};text-align:${align}">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td style="font-family:${font};text-align:${align};vertical-align:top">${small(w.card, '#EFD3B0')}<div style="font-size:20px;font-weight:700;line-height:1.3;color:#FDF5E8">${esc(b.name)}</div></td>${
          b.id ? `<td style="font-family:${font};text-align:${end};vertical-align:top;white-space:nowrap;padding-${align}:10px">${small(w.familyIdLabel, '#EFD3B0')}<div dir="ltr" style="font-family:'Courier New',monospace;font-size:17px;font-weight:700;color:#FDF5E8;text-align:${end}">${esc(b.id)}</div></td>` : ''}</tr></table>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#FFFFFF;border-radius:10px;margin:14px 0"><tr><td align="center" style="padding:12px;font-family:${font};font-size:14px;font-weight:700;color:#02155A;text-align:center">
<img src="cid:${QR_CID}" width="168" height="168" alt="${esc(w.qrAlt)}" style="display:block;margin:0 auto 4px"><div>${esc(w.show)}</div></td></tr></table>
${button(w.open, b.href)}<div style="font-size:13px;color:#E6DCCB;padding-top:12px;text-align:center">${esc(w.save)}</div></td></tr></table>`, '12px 28px');
      case 'rows':
        return row(`<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${b.rows.map(([l, v]) =>
          `<tr><td style="padding:8px 0;border-bottom:1px solid #EEE7DA;font-family:${font};font-size:15px;color:#4A5068;text-align:${align};vertical-align:top">${esc(l)}</td><td style="padding:8px 0;border-bottom:1px solid #EEE7DA;font-family:${font};font-size:15px;font-weight:700;text-align:${end}">${esc(v)}</td></tr>`).join('')}</table>`);
      case 'distribution':
        return row(`<table data-part="distribution" role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#F6E6CF;border:2px solid #C98A2E;border-radius:12px;border-collapse:separate"><tr><td style="padding:16px;font-family:${font};text-align:${align};color:#02155A;font-size:16px;line-height:1.5;font-weight:700">
${small(w.next, '#000000')}<div style="font-size:19px">${esc(b.title)}</div>
${b.when || b.where.length ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0">${b.when ? iconRow('calendar', '#000000', esc(b.when)) : ''}${b.where.length ? iconRow('pin', '#02155A', b.where.map(esc).join('<br>')) : ''}</table>` : ''}${
          b.map ? `<div><a href="${esc(b.map)}" style="font-size:14px;color:#02155A">${esc(w.map)} ${en ? '→' : '←'}</a></div>` : ''}<div style="font-size:14px;font-weight:400;color:#4D3008;padding-top:4px">${esc(b.bring)}</div></td></tr></table>`);
    }
  };

  const html = `<!doctype html>
<html lang="${lang}" dir="${dir}">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(c.subject)}</title></head>
<body style="margin:0;padding:0;background:#F7F3EC">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#F7F3EC"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" dir="${dir}" style="width:100%;max-width:600px;background:#FFFFFF;border-radius:10px;color:#1A1F36">
<tr><td style="background:#02155A;padding:20px 28px;border-radius:10px 10px 0 0"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td style="text-align:${align}"><img src="${esc(base)}/brand/logo-email-white.png" width="185" height="36" alt="${esc(w.org)}" style="display:inline-block;vertical-align:middle;color:#FDF5E8;font-family:${font};font-size:18px;font-weight:700"></td>
<td data-part="label" style="font-family:${font};font-size:12px;font-weight:700;letter-spacing:${en ? '0.08em' : '0'};color:#EFD3B0;text-align:${end};vertical-align:middle">${esc(c.label)}</td></tr></table></td></tr>
${row(`<h1 style="margin:0;font-size:24px;font-weight:700;color:#02155A;line-height:1.4">${esc(c.heading ?? c.subject)}</h1>`, '28px 28px 4px')}
${blocks.map(html1).join('\n')}
<tr><td height="20" style="font-size:0;line-height:20px">&nbsp;</td></tr>
<tr><td style="background:#F1EADF;padding:18px 28px;border-radius:0 0 10px 10px;font-family:${font};font-size:12px;line-height:1.7;color:#5A6070;text-align:${align}">
<div>${esc(address)}</div>${legal.length ? `<div>${legal.map(([l, url]) => `<a href="${esc(url)}" style="color:#02155A;font-weight:700">${esc(l)}</a>`).join(' · ')}</div>` : ''}${c.note ? `<div style="padding-top:6px">${esc(c.note)}</div>` : ''}
<div style="padding-top:6px"><a href="${esc(i.stopLink)}" style="color:#02155A">${esc(w.stop)}</a></div>
</td></tr>
</table></td></tr></table>
</body></html>`;

  const text1 = (b: Block): string => {
    switch (b.kind) {
      case 'text': return b.lines.join('\n') + (b.link?.href ?? '');
      case 'reference': return b.text;
      case 'list': return b.items.map((x) => `• ${x}`).join('\n');
      case 'button': return `${b.label}: ${b.href}`;
      case 'card': return [b.name, b.id ? `${w.familyId}: ${ltr(b.id)}` : '', `${w.open}: ${b.href}`, w.save].filter(Boolean).join('\n');
      case 'rows': return b.rows.map(([l, v]) => `${l}: ${v}`).join('\n');
      case 'distribution': return [`${w.next} · ${b.title}`, b.when, b.where.join(w.comma), b.map ? `${w.map}: ${b.map}` : '', b.bring].filter(Boolean).join('\n');
    }
  };
  const text = [...blocks.map(text1), [address, ...legal.map(([l, url]) => `${l}: ${url}`)].join('\n'), c.note ?? '', `${w.stop}: ${i.stopLink}`].filter(Boolean).join('\n\n');
  return { subject: c.subject, html, text, qr: i.purpose === 'approval_digital_id' ? i.link.split('#')[1] ?? null : null };
}
