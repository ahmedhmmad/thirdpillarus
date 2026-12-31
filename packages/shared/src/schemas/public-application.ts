import { z } from 'zod';
import { fullName, HOUSING, NAME_PARTS, PARENT_STATUS, SCHOOLING } from './families';
import type { ResolvedQuestion } from '../forms/catalog';

/**
 * The public application form (design 5.7): the family-knowable subset of staff intake, asked once. The page saves it as a draft
 * on the server on every step; at submit it becomes an ordinary intake (`toIntakeInput`) and goes through the same validation as staff entry.
 */

/** The consent wording the family sees and that every event it writes names (design 5.5). Arabic wording awaits a native-speaker review (review-response section C). */
export const PUBLIC_WORDING_VERSION = '2026-12-v1';

export interface PublicConsentWording {
  version: string;
  /** What ticking "I have read the privacy notice" means. Required to submit. */
  privacy: { ar: string; en: string };
  /** The three optional boxes. Unticked by default; declining changes nothing about eligibility. */
  whatsapp: { ar: string; en: string };
  sms: { ar: string; en: string };
  email: { ar: string; en: string };
  declineNote: { ar: string; en: string };
}

export const PUBLIC_CONSENT_WORDING: PublicConsentWording = {
  version: PUBLIC_WORDING_VERSION,
  privacy: {
    en: 'I have read the privacy notice and I agree that Third Pillar keeps my family’s details to review our application.',
    ar: 'قرأتُ إشعار الخصوصية وأوافق على أن تحتفظ ثيرد بيلر ببيانات أسرتي لمراجعة طلبنا.',
  },
  whatsapp: {
    en: 'I agree to receive WhatsApp messages from Third Pillar regarding my registration, application status, digital family ID, assistance notifications, distribution appointments, and related beneficiary services. I may withdraw my consent at any time without affecting my eligibility for assistance.',
    ar: 'أوافق على تلقي رسائل واتساب من ثيرد بيلر بخصوص تسجيلي وحالة طلبي وبطاقة العائلة الرقمية وإشعارات المساعدة ومواعيد التوزيع والخدمات الأخرى ذات الصلة بالمستفيدين. يمكنني سحب موافقتي في أي وقت دون أن يؤثر ذلك على أهليتي للحصول على المساعدة.',
  },
  sms: {
    en: 'I agree to receive SMS messages from Third Pillar regarding my registration, application status, digital family ID, assistance notifications, distribution appointments, and related beneficiary services. I may withdraw my consent at any time without affecting my eligibility for assistance.',
    ar: 'أوافق على تلقي رسائل نصية SMS من ثيرد بيلر بخصوص تسجيلي وحالة طلبي وبطاقة العائلة الرقمية وإشعارات المساعدة ومواعيد التوزيع والخدمات الأخرى ذات الصلة بالمستفيدين. يمكنني سحب موافقتي في أي وقت دون أن يؤثر ذلك على أهليتي للحصول على المساعدة.',
  },
  email: {
    en: 'I agree to receive emails from Third Pillar regarding my registration, application status, digital family ID, assistance notifications, distribution appointments, and related beneficiary services. I may withdraw my consent at any time without affecting my eligibility for assistance.',
    ar: 'أوافق على تلقي رسائل بريد إلكتروني من ثيرد بيلر بخصوص تسجيلي وحالة طلبي وبطاقة العائلة الرقمية وإشعارات المساعدة ومواعيد التوزيع والخدمات الأخرى ذات الصلة بالمستفيدين. يمكنني سحب موافقتي في أي وقت دون أن يؤثر ذلك على أهليتي للحصول على المساعدة.',
  },
  declineNote: {
    en: 'These boxes are optional. If you leave them empty your application is reviewed in exactly the same way.',
    ar: 'هذه الخانات اختيارية. إن تركتها فارغة فسيُراجَع طلبك بالطريقة نفسها تمامًا.',
  },
};

export const PUBLIC_FAMILY_TYPES = ['single_mother', 'single_father', 'two_parents', 'no_children', 'elderly'] as const;
export const PUBLIC_MEMBER_ROLES = ['head', 'spouse', 'child', 'other_adult'] as const;
export const PUBLIC_MAX_MEMBERS = 20;
/** The largest draft the server keeps: a bound on what an anonymous caller can store. */
export const PUBLIC_MAX_DRAFT_BYTES = 64 * 1024;

const text = (max: number) => z.string().trim().max(max);
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

/** One person in the draft. `idNumber` is write-only: the server seals it and the draft keeps `idLast4` for display. */
export const PublicMemberSchema = z.object({
  key: z.string().trim().min(1).max(64),
  /** The name in one piece: an invitation's, or a draft from before the four parts. The page moves it into the first box. */
  name: text(200).optional(),
  nameParts: z.object({ first: text(200).optional(), father: text(200).optional(), grandfather: text(200).optional(), family: text(200).optional() }).strict().optional(),
  dob: z.union([isoDate, z.literal('')]).optional(),
  gender: z.enum(['male', 'female']).optional(),
  role: z.enum(PUBLIC_MEMBER_ROLES).optional(),
  schooling: z.enum(SCHOOLING).optional(),
  idNumber: text(40).optional(),
  idLast4: z.string().regex(/^[0-9A-Z]{4}$/).optional(),
}).strict();
export type PublicMember = z.output<typeof PublicMemberSchema>;

/** A draft as it is saved: every field optional, nothing unknown, everything bounded. */
export const PublicDraftSchema = z.object({
  lang: z.enum(['ar', 'en']).optional(),
  step: z.number().int().min(0).max(3).optional(),
  familyType: z.enum(PUBLIC_FAMILY_TYPES).optional(),
  governorate: text(200).optional(),
  area: text(200).optional(),
  details: text(500).optional(),
  housing: z.enum(HOUSING).optional(),
  wouldRent: z.boolean().optional(),
  otherParentStatus: z.enum(PARENT_STATUS).optional(),
  otherParentExplanation: text(1000).optional(),
  members: z.array(PublicMemberSchema).max(PUBLIC_MAX_MEMBERS).optional(),
  phone: text(40).optional(),
  email: text(320).optional(),
  privacyAccepted: z.boolean().optional(),
  whatsapp: z.boolean().optional(),
  sms: z.boolean().optional(),
  emailOptIn: z.boolean().optional(),
  /** The published form version the page loaded (sent with the saves; the server keeps the first and never stores it in the answers). */
  formVersion: z.number().int().positive().max(1_000_000).optional(),
}).strict();
export type PublicDraft = z.output<typeof PublicDraftSchema>;

/** Arabic letters in the name: it goes in the Arabic name field, otherwise in the English one. */
const hasArabic = (s: string): boolean => /[؀-ۿ]/.test(s);

/**
 * The staff intake shape of a finished draft (not yet parsed: `makeValidatedIntakeSchema(phoneCode)` does that, so the public form is
 * held to exactly the staff rules). Sealed ID numbers travel beside it in `_ids`, never in this object. Answers the family cannot
 * give (Muslim, Sayyid) are `unsure`; the wakalah is not asked online (staff record it later: `wakalahDeferred`).
 */
export function toIntakeInput(d: PublicDraft, wordingVersion: string = PUBLIC_WORDING_VERSION): Record<string, unknown> {
  const members = d.members ?? [];
  const head = members.find((m) => m.role === 'head');
  const married = d.familyType === 'two_parents';
  const parent = d.familyType === 'single_mother' || d.familyType === 'single_father';
  const ticked = { whatsapp: d.whatsapp === true, sms: d.sms === true, email: false };
  const anyTicked = ticked.whatsapp || ticked.sms;
  return {
    familyType: d.familyType,
    units: [{
      key: 'u1',
      headKey: head?.key ?? '',
      members: members.map((m) => {
        const name = fullName(m.nameParts ?? {});
        return {
          key: m.key,
          ...(name ? (hasArabic(name) ? { nameArParts: m.nameParts } : { nameEnParts: m.nameParts }) : {}),
          dob: m.dob ?? '',
          gender: m.gender,
          roleInHousehold: m.role,
          ...(married && (m.role === 'head' || m.role === 'spouse') ? { maritalStatus: 'married' } : {}),
          muslim: 'unsure',
          sayyid: 'unsure',
          ...(m.key === head?.key && d.phone ? { phone: d.phone } : {}),
        };
      }),
    }],
    address: { governorate: d.governorate, area: d.area, ...(d.details ? { details: d.details } : {}) },
    housing: d.housing,
    ...(d.housing === 'displaced' && d.wouldRent !== undefined ? { wouldRent: d.wouldRent } : {}),
    children: members.filter((m) => m.role === 'child' && m.schooling).map((m) => ({ personKey: m.key, schooling: m.schooling })),
    ...(parent && d.otherParentStatus
      ? { fatherDetails: { status: { status: d.otherParentStatus, ...(d.otherParentExplanation ? { explanation: d.otherParentExplanation } : {}) } } }
      : {}),
    preferredLanguage: d.lang ?? 'ar',
    consent: {
      privacyNoticeVersion: wordingVersion,
      wakalahWordingVersion: 'not_asked_online',
      wakalahAcknowledged: false,
      wakalahDeferred: true,
      privacyAcknowledged: d.privacyAccepted === true,
      perPerson: members.map((m) => ({
        personKey: m.key,
        agreed: d.privacyAccepted === true,
        messaging: m.key === head?.key && anyTicked ? { ...ticked, wordingVersion } : { whatsapp: false, sms: false, email: false },
      })),
    },
  };
}

/**
 * Where a finished draft is incomplete, as paths into the draft (not into the intake shape): what the page needs to send the family back to the right step.
 * With `resolved` (the draft's form version, resolveForm(..., 'public')) the questions an admin may change follow its required flags.
 */
export function draftProblems(d: PublicDraft, resolved?: Record<string, ResolvedQuestion>): string[] {
  const req = (id: string, today: boolean): boolean => (resolved ? resolved[id]?.required ?? today : today);
  const out: string[] = [];
  const members = d.members ?? [];
  if (!d.familyType) out.push('familyType');
  if (!d.governorate?.trim()) out.push('governorate');
  if (req('area', true) && !d.area?.trim()) out.push('area');
  if (req('details', false) && !d.details?.trim()) out.push('details');
  if (req('housing', true) && !d.housing) out.push('housing');
  if ((d.familyType === 'single_mother' || d.familyType === 'single_father') && !d.otherParentStatus) out.push('otherParentStatus');
  if (d.otherParentStatus === 'other' && !d.otherParentExplanation?.trim()) out.push('otherParentExplanation');
  if (members.filter((m) => m.role === 'head').length !== 1) out.push('members');
  members.forEach((m, i) => {
    for (const part of NAME_PARTS) if (!m.nameParts?.[part]?.trim()) out.push(`members.${i}.nameParts.${part}`);
    if (!m.dob) out.push(`members.${i}.dob`);
    if (!m.gender) out.push(`members.${i}.gender`);
    if (req('member.role', false) && !m.role) out.push(`members.${i}.role`);
    if (req('member.schooling', false) && m.role === 'child' && !m.schooling) out.push(`members.${i}.schooling`);
    if (req('member.idNumber', false) && m.role !== 'child' && !m.idLast4 && !m.idNumber?.trim()) out.push(`members.${i}.idNumber`);
  });
  if (req('phone', true) && !d.phone?.trim()) out.push('phone');
  if (req('email', false) && !d.email?.trim()) out.push('email');
  if (d.privacyAccepted !== true) out.push('privacyAccepted');
  return out;
}

/** POST /api/public/apply/:cc/submit */
export const PublicSubmitSchema = z.object({
  submitKey: z.string().uuid(),
  turnstileToken: z.string().min(1).max(4096),
}).strict();
export type PublicSubmitInput = z.output<typeof PublicSubmitSchema>;

/**
 * The label of the staff intake WhatsApp checkbox (owner's wording, verbatim; the intake screen shows it beside each person who has a phone).
 * Arabic is a faithful translation that needs native review.
 */
export const STAFF_INTAKE_WHATSAPP_WORDING = {
  version: PUBLIC_WORDING_VERSION,
  en: 'I confirm that this beneficiary has agreed to receive WhatsApp communications from Third Pillar regarding registration, application status, digital family ID, assistance notifications, and distribution reminders.',
  ar: 'أؤكد أن هذا المستفيد قد وافق على تلقي رسائل واتساب من ثيرد بيلر بخصوص التسجيل وحالة الطلب وبطاقة العائلة الرقمية وإشعارات المساعدة وتذكيرات التوزيع.',
} as const;

/** The staff SMS checkbox: the WhatsApp wording with the channel named SMS (mirrored, as the public form mirrors it; Arabic awaits the same native review). */
export const STAFF_INTAKE_SMS_WORDING = {
  version: PUBLIC_WORDING_VERSION,
  en: STAFF_INTAKE_WHATSAPP_WORDING.en.replace('WhatsApp communications', 'SMS communications'),
  ar: STAFF_INTAKE_WHATSAPP_WORDING.ar.replace('رسائل واتساب', 'رسائل نصية SMS'),
} as const;
