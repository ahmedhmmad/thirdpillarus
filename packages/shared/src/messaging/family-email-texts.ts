import { z } from 'zod';
import type { MessagePurpose } from '../schemas/messaging';

/**
 * The words of the seven family emails, as fields a System Admin can change (owner, 2027-01-02). The layout, the greeting, the closing, the
 * ID card, the links and the footer belong to the system (family-email.ts). `{phone}` and the like are filled in when the email goes; words
 * in [square brackets] are left out when their detail is missing. Imported by path, like the renderer.
 */
export type EmailLang = 'en' | 'ar';
export type EmailText = Record<string, string>;
export type EmailTexts = Record<EmailLang, EmailText>;
/** The seven automatic emails, and 'custom': one a System Admin made (email_templates, 0129), which staff send by hand from a family's page. */
export type EmailKind = MessagePurpose | 'custom';

/** The details a country or a family may not have: their words must be able to drop out. */
const MAY_BE_MISSING = ['phone', 'programs'];

interface FieldRule { /** details this field can fill in */ fills?: readonly string[]; /** the detail it must not lose */ needs?: string; /** paragraphs, not one line */ long?: boolean }

const PHONE = { fills: ['phone'], long: true } as const;
export const EMAIL_FIELDS: Record<EmailKind, Record<string, FieldRule>> = {
  invitation: { subject: {}, heading: {}, intro: { fills: ['country'], long: true }, beforeButton: { long: true }, button: {}, small: { fills: ['expires'], needs: 'expires', long: true }, end: PHONE },
  application_received: { subject: { fills: ['reference'] }, heading: {}, intro: { long: true }, keep: {}, next: { long: true }, upload: {}, uploadLink: {} },
  approval_digital_id: { subject: {}, heading: {}, intro: { long: true }, bring: {}, note: {} },
  distribution_reminder: { subject: { fills: ['date'] }, heading: {}, intro: { long: true }, bring: {}, end: PHONE },
  additional_document: { subject: {}, heading: {}, intro: { fills: ['count'], long: true }, beforeButton: { long: true }, button: {}, small: PHONE },
  waiting_list: { subject: {}, heading: {}, intro: { fills: ['programs'], long: true }, next: { long: true }, end: PHONE },
  not_approved: { subject: {}, heading: {}, intro: { long: true }, end: PHONE },
  custom: { subject: {}, heading: {}, body: PHONE },
};
export const emailFields = (purpose: EmailKind): string[] => Object.keys(EMAIL_FIELDS[purpose]);

/** The owner's approved document "Email notifications – content for approval" (2026-12-30), word for word: version 1 of every automatic email. One made later starts empty. */
export const ORIGINAL_EMAIL_TEXTS: Record<EmailKind, EmailTexts> = {
  custom: { en: { subject: '', heading: '', body: '' }, ar: { subject: '', heading: '', body: '' } },
  invitation: {
    en: {
      subject: 'Apply For Assistance with Third Pillar Charity', heading: 'Apply for assistance',
      intro: 'You are invited to apply for assistance from Third Pillar Charity in {country}.',
      beforeButton: 'Use your personal link to fill in the application. It takes about 15 minutes:', button: 'Start my application',
      small: 'This link is only for your family and works until {expires}.', end: 'If you have questions, message us on WhatsApp[ or call {phone}].',
    },
    ar: {
      subject: 'التقديم للحصول على مساعدة من مؤسسة ثيرد بيلر', heading: 'التقديم للحصول على مساعدة',
      intro: 'ندعوك للتقديم للحصول على مساعدة من مؤسسة ثيرد بيلر في {country}.',
      beforeButton: 'استخدم رابطك الخاص لتعبئة الطلب، ويستغرق ذلك حوالي 15 دقيقة:', button: 'ابدأ طلبي',
      small: 'هذا الرابط خاص بأسرتك فقط، وصالح حتى {expires}.', end: 'للاستفسار راسلنا عبر واتساب[ أو اتصل على {phone}].',
    },
  },
  application_received: {
    en: {
      subject: 'Application Received ({reference})', heading: 'Application received',
      intro: 'Thank you. We have received your family’s application to Third Pillar Charity.', keep: 'Please keep it for any questions.',
      next: 'Our team will review your application and contact you if we have any additional follow up required.',
      upload: 'Some documents are still needed. You can upload them here:', uploadLink: 'Upload documents',
    },
    ar: {
      subject: 'تم استلام الطلب ({reference})', heading: 'تم استلام الطلب',
      intro: 'شكراً لك. استلمنا طلب أسرتك لدى مؤسسة ثيرد بيلر.', keep: 'يرجى الاحتفاظ به لأي استفسار.',
      next: 'سيراجع فريقنا الطلب ويتواصل معكم إذا احتجنا إلى أي متابعة إضافية.',
      upload: 'لا تزال بعض الوثائق مطلوبة. يمكنكم رفعها هنا:', uploadLink: 'رفع الوثائق',
    },
  },
  approval_digital_id: {
    en: {
      subject: 'Your Application has been approved', heading: 'Your application has been approved',
      intro: 'We are pleased to tell you that your family’s application to Third Pillar Charity has been approved. Your Family ID is below. Please keep this email.',
      bring: 'Please bring your National ID Card/Passport & Charity Digital ID. Only adults listed in your family can collect.',
      note: 'This one-time message is sent to every approved family. It contains your Family ID, so please do not forward it.',
    },
    ar: {
      subject: 'تمت الموافقة على طلبكم', heading: 'تمت الموافقة على طلبكم',
      intro: 'يسعدنا إبلاغكم بأنه تمت الموافقة على طلب أسرتكم لدى مؤسسة ثيرد بيلر. تجدون رقم العائلة أدناه، يرجى الاحتفاظ بهذه الرسالة.',
      bring: 'يرجى إحضار البطاقة الوطنية/جواز السفر والبطاقة الرقمية للمؤسسة. يحق الاستلام فقط للبالغين المسجّلين في أسرتكم.',
      note: 'تُرسل هذه الرسالة مرة واحدة لكل أسرة تمت الموافقة عليها. تحتوي على رقم العائلة، لذا يرجى عدم إعادة توجيهها.',
    },
  },
  distribution_reminder: {
    en: {
      subject: 'Reminder: Aid Distribution on {date}', heading: 'Reminder: aid distribution', intro: 'This is a reminder about your next distribution.',
      bring: 'Please bring your National ID Card/Passport & Charity Digital ID. Only adults listed in your family can collect.',
      end: 'If you can’t come, message us on WhatsApp[ or call {phone}].',
    },
    ar: {
      subject: 'تذكير: موعد توزيع المساعدات {date}', heading: 'تذكير: موعد توزيع المساعدات', intro: 'هذا تذكير بموعد التوزيع القادم.',
      bring: 'يرجى إحضار البطاقة الوطنية/جواز السفر والبطاقة الرقمية للمؤسسة. يحق الاستلام فقط للبالغين المسجّلين في أسرتكم.',
      end: 'إذا لم تتمكنوا من الحضور، راسلونا عبر واتساب[ أو اتصلوا على {phone}].',
    },
  },
  additional_document: {
    en: {
      subject: 'An additional document is needed', heading: 'An additional document is needed',
      intro: 'To continue with your family’s file, we need {count} more document(s):', beforeButton: 'Please upload them using this secure link:', button: 'Upload documents',
      small: 'The link works for 14 days. If you can’t get a document, reply on WhatsApp[ or call {phone}] and tell us why.',
    },
    ar: {
      subject: 'مطلوب وثيقة إضافية', heading: 'مطلوب وثيقة إضافية',
      intro: 'لمتابعة ملف أسرتكم، نحتاج إلى {count} وثيقة إضافية:', beforeButton: 'يرجى رفعها عبر هذا الرابط الآمن:', button: 'رفع الوثائق',
      small: 'الرابط صالح لمدة 14 يوماً. إذا لم تتمكنوا من الحصول على وثيقة، راسلونا عبر واتساب[ أو اتصلوا على {phone}] وأخبرونا بالسبب.',
    },
  },
  waiting_list: {
    en: {
      subject: 'Your application is on the waiting list', heading: 'You are on the waiting list',
      intro: 'Thank you for your patience. Your family’s application has been reviewed and added to the waiting list[ for {programs}].',
      next: 'We will contact you as soon as a place is available. You don’t need to apply again.', end: 'If your situation changes, message us on WhatsApp[ or call {phone}].',
    },
    ar: {
      subject: 'طلبكم على قائمة الانتظار', heading: 'طلبكم على قائمة الانتظار',
      intro: 'شكراً لصبركم. تمت مراجعة طلب أسرتكم وإضافته إلى قائمة الانتظار[ لبرنامج {programs}].',
      next: 'سنتواصل معكم فور توفّر مكان، ولا حاجة لإعادة التقديم.', end: 'إذا تغيّر وضعكم، راسلونا عبر واتساب[ أو اتصلوا على {phone}].',
    },
  },
  not_approved: {
    en: {
      subject: 'An update on your application', heading: 'An update on your application',
      intro: 'Thank you for applying to Third Pillar Charity. After reviewing your application, we are not able to approve it at this time.',
      end: 'If you have questions, please contact us on WhatsApp[ or call {phone}].',
    },
    ar: {
      subject: 'تحديث بشأن طلبكم', heading: 'تحديث بشأن طلبكم',
      intro: 'شكراً لتقديمكم طلباً لدى مؤسسة ثيرد بيلر. بعد مراجعة الطلب، لا يمكننا الموافقة عليه في الوقت الحالي.',
      end: 'للاستفسار، يرجى التواصل معنا عبر واتساب[ أو الاتصال على {phone}].',
    },
  },
};

/** Puts the details in. Words in brackets go when one of their details is missing. The values are never read as a template themselves. */
export function fillEmailText(text: string, values: Record<string, string>): string {
  const marks = (s: string): string => s.replace(/\{(\w+)\}/g, (_, k: string) => values[k] ?? '');
  return text.replace(/\[([^[\]]*)\]|\{\w+\}/g, (whole, inner: string | undefined) =>
    inner === undefined ? marks(whole) : [...inner.matchAll(/\{(\w+)\}/g)].every((m) => values[m[1]!]) ? marks(inner) : '');
}

export const EMAIL_TEXT_MAX = { line: 200, long: 2000 } as const;
/** What is wrong with a field, and the detail it is about. The page turns `kind` into words. */
export interface EmailTextProblem { kind: 'required' | 'long' | 'line' | 'unknown' | 'missing' | 'brackets'; mark: string }

export function emailTextProblem(purpose: EmailKind, field: string, text: string): EmailTextProblem | null {
  const rule = EMAIL_FIELDS[purpose][field] ?? {};
  const no = (kind: EmailTextProblem['kind'], mark = ''): EmailTextProblem => ({ kind, mark });
  const value = text.trim();
  if (!value) return no('required');
  if (value.length > (rule.long ? EMAIL_TEXT_MAX.long : EMAIL_TEXT_MAX.line)) return no('long', String(rule.long ? EMAIL_TEXT_MAX.long : EMAIL_TEXT_MAX.line));
  if (!rule.long && /[\r\n\u2028\u2029]/.test(value)) return no('line');
  const fills = rule.fills ?? [];
  const stray = (value.match(/\{[^{}]*\}?|\}/g) ?? []).find((m) => !fills.includes(m.slice(1, -1)) || !m.endsWith('}') || m.length < 3);
  if (stray) return no('unknown', stray);
  const outside = value.replace(/\[[^[\]]*\]/g, (m) => (/\{\w+\}/.test(m) ? '' : m)); // what is left of a bracket is one that is open, nested, or around no detail
  if (/[[\]]/.test(outside)) return no('brackets');
  const loose = MAY_BE_MISSING.find((k) => outside.includes(`{${k}}`));
  if (loose) return no('brackets', `{${loose}}`);
  if (rule.needs && !outside.includes(`{${rule.needs}}`)) return no('missing', `{${rule.needs}}`);
  return null;
}

const clean = (v: unknown): unknown => (typeof v === 'string' ? v.replace(/\r\n?/g, '\n').trim() : v);
const textSchema = (purpose: EmailKind) => z.object(Object.fromEntries(emailFields(purpose).map((f) => [f, z.preprocess(clean, z.string().superRefine((v, ctx) => {
  const p = emailTextProblem(purpose, f, v);
  if (p) ctx.addIssue({ code: z.ZodIssueCode.custom, message: `${p.kind}${p.mark ? ` ${p.mark}` : ''}` });
}))]))).strict();

/** Both languages, every field of this email. */
export const emailTextsSchema = (purpose: EmailKind) => z.object({ en: textSchema(purpose), ar: textSchema(purpose) }).strict() as unknown as z.ZodType<EmailTexts, z.ZodTypeDef, unknown>;
/** `editedAt` is the draft the person read: if somebody saved it again since, it is refused. */
export const ApproveEmailTextSchema = z.object({ editedAt: z.string().datetime() }).strict();

interface StaffName { nameEn: string | null; nameAr: string | null }
/** One saved text as the API returns it. Version 1 is the original above and has no row. `version` and `inUseFrom` are null on a draft. `templateId`: for 'custom' only. */
export interface EmailTextVersion {
  id: string; purpose: EmailKind; templateId: string | null; version: number | null; texts: EmailTexts;
  editedByName: StaffName | null; editedAt: string; approvedByName: StaffName | null; inUseFrom: string | null;
}

export const EMAIL_TEMPLATE_NAME_MAX = 80;
const templateName = z.string().trim().min(1).max(EMAIL_TEMPLATE_NAME_MAX);
export const NewEmailTemplateSchema = z.object({ name: templateName }).strict();
/** Another name, or out of (and back into) the list staff choose from. */
export const EditEmailTemplateSchema = z.object({ name: templateName, hidden: z.boolean() }).strict();
/** An email staff send by hand. `texts`: the text in use, null until a System Admin started using one. */
export interface EmailTemplate { id: string; name: string; hidden: boolean; texts: EmailTexts | null }

/** Staff send one of these emails to one person of a family. */
export const SendFamilyEmailSchema = z.object({ templateId: z.string().uuid(), personId: z.string().uuid() }).strict();
export type SendFamilyEmailInput = z.infer<typeof SendFamilyEmailSchema>;
/** `waits`: why it does not go at once. */
export interface FamilyEmailQueued { outboxId: string; waits: 'paused' | 'quiet_hours' | null }
/** What a family agrees to for these emails (the "assistance notifications" of the consent forms). */
export const CUSTOM_EMAIL_CONSENT = 'assistance_notifications';
