import { z } from 'zod';

/**
 * The intake questions an admin may re-word or make optional, per country (Phase 5a). Only `labelEn`, `labelAr` and `required`
 * are editable. Consent, privacy and wakalah wording is not here. Default labels are today's strings (the public apply form's
 * wording where the staff intake differs), so nothing changes until an admin edits something.
 */
export type FormSection = 'household' | 'members' | 'contact' | 'income' | 'medical';
export type FormName = 'public' | 'staff';
export type LockReason = { en: string; ar: string; conditional?: true };
export type FormQuestion = {
  id: string;
  section: FormSection;
  /** The forms that ask it today; empty: no form asks it yet, but the lock already applies. */
  forms: FormName[];
  labelEn: string;
  labelAr: string;
  required: boolean;
  locked?: LockReason;
};

const DUPLICATE: LockReason = { en: 'Used to find families that are already registered.', ar: 'يُستخدم لاكتشاف الأسر المسجلة مسبقًا.' };
const IDENTITY: LockReason = { en: 'Used to find registered families, and on the digital ID and messages.', ar: 'يُستخدم لاكتشاف الأسر المسجلة، وفي الهوية الرقمية والرسائل.' };
const ZAKAT: LockReason = { en: 'Used to assess zakat eligibility.', ar: 'يُستخدم لتقييم استحقاق الزكاة.' };
const ELIGIBILITY: LockReason = { en: 'Used by eligibility rules and reports.', ar: 'تستخدمه قواعد الاستحقاق والتقارير.' };

export const FORM_QUESTIONS: ReadonlyArray<FormQuestion> = [
  // household
  // locked: apps/api/src/modules/zakat/assessments.service.ts, packages/shared/src/zakat-resolve.ts (family type decides the guardian rule)
  { id: 'familyType', section: 'household', forms: ['public', 'staff'], labelEn: 'Which describes your household?', labelAr: 'أي وصف ينطبق على أسرتك؟', required: true, locked: ZAKAT },
  // locked: plan minimum (Phase 5a global constraints); no code reader found by the grep
  { id: 'governorate', section: 'household', forms: ['public', 'staff'], labelEn: 'Governorate or city', labelAr: 'المحافظة أو المدينة', required: true, locked: ELIGIBILITY },
  { id: 'area', section: 'household', forms: ['public', 'staff'], labelEn: 'Area or neighbourhood', labelAr: 'المنطقة أو الحي', required: true },
  // Apartment/unit number lives in the address details. locked: plan minimum. The public label "(optional)" can't stand once
  // the field is always required, so the default is the staff wording.
  { id: 'details', section: 'household', forms: ['public', 'staff'], labelEn: 'Street, building, floor, apartment', labelAr: 'الشارع والمبنى والطابق والشقة', required: true, locked: ELIGIBILITY },
  { id: 'housing', section: 'household', forms: ['public', 'staff'], labelEn: 'Where does your family live now?', labelAr: 'أين تسكن أسرتك الآن؟', required: true },

  // members
  // locked: apps/api/src/modules/families/intake.service.ts (findDuplicates, name+dob), apps/api/src/modules/families/digital-id.service.ts
  { id: 'member.name', section: 'members', forms: ['public', 'staff'], labelEn: 'Full name', labelAr: 'الاسم الكامل', required: true, locked: IDENTITY },
  // locked: apps/api/src/modules/families/intake.service.ts (name+dob), apps/api/src/modules/zakat/assessments.service.ts (age)
  { id: 'member.dob', section: 'members', forms: ['public', 'staff'], labelEn: 'Date of birth', labelAr: 'تاريخ الميلاد', required: true, locked: DUPLICATE },
  // locked: plan minimum; packages/shared/src/family-units.ts (head and unit type)
  { id: 'member.gender', section: 'members', forms: ['public', 'staff'], labelEn: 'Gender', labelAr: 'الجنس', required: true, locked: ELIGIBILITY },
  // locked: apps/api/src/modules/families/intake.service.ts (findDuplicates, id_hmac). The public label "(optional)" can't stand
  // once the field is always required, so the default is the staff wording.
  { id: 'member.idNumber', section: 'members', forms: ['public', 'staff'], labelEn: 'National ID / passport no.', labelAr: 'رقم الهوية / جواز السفر', required: true, locked: DUPLICATE },
  { id: 'member.role', section: 'members', forms: ['public', 'staff'], labelEn: 'Relationship', labelAr: 'صلة القرابة', required: true },
  { id: 'member.schooling', section: 'members', forms: ['public', 'staff'], labelEn: 'In school?', labelAr: 'هل يدرس؟', required: false },
  { id: 'member.maritalStatus', section: 'members', forms: ['staff'], labelEn: 'Marital status', labelAr: 'الحالة الاجتماعية', required: false },
  // locked: packages/shared/src/zakat-engine.ts (assessAdult)
  { id: 'member.muslim', section: 'members', forms: ['staff'], labelEn: 'Is this person Muslim?', labelAr: 'هل هذا الشخص مسلم؟', required: true, locked: ZAKAT },
  // locked: packages/shared/src/zakat-engine.ts (assessAdult), packages/shared/src/zakat-resolve.ts
  { id: 'member.sayyid', section: 'members', forms: ['staff'], labelEn: 'Is this person Sayyid / Sharif (descendant of the Prophet)?', labelAr: 'هل هذا الشخص سيد / شريف (من نسل النبي ﷺ)؟', required: true, locked: ZAKAT },

  // contact
  // locked: apps/api/src/modules/families/intake.service.ts (findDuplicates, phone), apps/api/src/modules/families/digital-id.service.ts,
  // apps/worker/src/jobs/send-household-message.ts
  { id: 'phone', section: 'contact', forms: ['public', 'staff'], labelEn: 'Mobile number', labelAr: 'رقم الجوال', required: true, locked: IDENTITY },
  { id: 'email', section: 'contact', forms: ['public'], labelEn: 'Email (optional)', labelAr: 'البريد الإلكتروني (اختياري)', required: false },

  // income
  // locked: packages/shared/src/zakat-engine.ts (assessAdult: no wealth answer is wealth_missing)
  { id: 'member.hasWealth', section: 'income', forms: ['staff'], labelEn: 'Does this person have any income or assets?', labelAr: 'هل لدى هذا الشخص دخل أو أصول؟', required: true, locked: ZAKAT },
  // locked, conditional: required whenever hasWealth is yes; packages/shared/src/zakat-engine.ts (WealthAnswers)
  { id: 'wealth.monthlyIncome', section: 'income', forms: ['staff'], labelEn: 'Monthly income', labelAr: 'الدخل الشهري', required: false,
    locked: { en: 'Required whenever the family has income or assets. Used to assess zakat.', ar: 'مطلوب كلما كان لدى الأسرة دخل أو أصول. يُستخدم لتقييم الزكاة.', conditional: true } },
  // locked: packages/shared/src/zakat-engine.ts (netUsdMinor)
  { id: 'wealth.cash', section: 'income', forms: ['staff'], labelEn: 'Cash on hand and in bank', labelAr: 'النقد في اليد وفي البنك', required: true, locked: ZAKAT },
  { id: 'wealth.gold', section: 'income', forms: ['staff'], labelEn: 'Total value of gold', labelAr: 'القيمة الإجمالية للذهب', required: true, locked: ZAKAT },
  { id: 'wealth.silver', section: 'income', forms: ['staff'], labelEn: 'Total value of silver', labelAr: 'القيمة الإجمالية للفضة', required: true, locked: ZAKAT },
  { id: 'wealth.otherAssets', section: 'income', forms: ['staff'], labelEn: 'Other wealth and assets', labelAr: 'ثروة وأصول أخرى', required: true, locked: ZAKAT },
  { id: 'wealth.owedToThem', section: 'income', forms: ['staff'], labelEn: 'Money owed to them', labelAr: 'أموال مستحقة له', required: true, locked: ZAKAT },
  { id: 'wealth.debts', section: 'income', forms: ['staff'], labelEn: 'Debts they owe', labelAr: 'ديون عليه', required: true, locked: ZAKAT },
  // locked: plan minimum. No form asks it yet (no current string: new label).
  { id: 'wealth.rent', section: 'income', forms: [], labelEn: 'Monthly rent', labelAr: 'الإيجار الشهري', required: true, locked: ELIGIBILITY },

  // medical
  // locked: plan minimum; medical_needs.conditions read by apps/api/src/modules/families/documents.service.ts
  { id: 'medical.condition', section: 'medical', forms: ['staff'], labelEn: 'Condition / diagnosis', labelAr: 'الحالة / التشخيص', required: true, locked: ELIGIBILITY },
  { id: 'medical.urgency', section: 'medical', forms: ['staff'], labelEn: 'Urgency', labelAr: 'درجة الاستعجال', required: true },
  // locked: plan minimum; medical_needs.evacuated read by apps/api/src/modules/families/documents.service.ts.
  // No form asks it yet (no current string: new label).
  { id: 'medical.evacuated', section: 'medical', forms: [], labelEn: 'Medically evacuated from Gaza?', labelAr: 'هل تم إجلاؤه طبيًا من غزة؟', required: true, locked: ELIGIBILITY },
];

/** The fields the reader grep found (or the plan names as the minimum), with where each is read. Every one is locked above. */
export const LOCK_SOURCES: ReadonlyArray<{ id: string; source: string }> = [
  { id: 'familyType', source: 'apps/api/src/modules/zakat/assessments.service.ts; packages/shared/src/zakat-resolve.ts' },
  { id: 'governorate', source: 'plan minimum' },
  { id: 'details', source: 'plan minimum (apartment/unit number)' },
  { id: 'member.name', source: 'apps/api/src/modules/families/intake.service.ts; apps/api/src/modules/families/digital-id.service.ts' },
  { id: 'member.dob', source: 'apps/api/src/modules/families/intake.service.ts; apps/api/src/modules/zakat/assessments.service.ts' },
  { id: 'member.gender', source: 'plan minimum; packages/shared/src/family-units.ts' },
  { id: 'member.idNumber', source: 'apps/api/src/modules/families/intake.service.ts' },
  { id: 'member.muslim', source: 'packages/shared/src/zakat-engine.ts' },
  { id: 'member.sayyid', source: 'packages/shared/src/zakat-engine.ts; packages/shared/src/zakat-resolve.ts' },
  { id: 'phone', source: 'apps/api/src/modules/families/intake.service.ts; apps/api/src/modules/families/digital-id.service.ts; apps/worker/src/jobs/send-household-message.ts' },
  { id: 'member.hasWealth', source: 'packages/shared/src/zakat-engine.ts' },
  { id: 'wealth.monthlyIncome', source: 'packages/shared/src/zakat-engine.ts (conditional)' },
  { id: 'wealth.cash', source: 'packages/shared/src/zakat-engine.ts' },
  { id: 'wealth.gold', source: 'packages/shared/src/zakat-engine.ts' },
  { id: 'wealth.silver', source: 'packages/shared/src/zakat-engine.ts' },
  { id: 'wealth.otherAssets', source: 'packages/shared/src/zakat-engine.ts' },
  { id: 'wealth.owedToThem', source: 'packages/shared/src/zakat-engine.ts' },
  { id: 'wealth.debts', source: 'packages/shared/src/zakat-engine.ts' },
  { id: 'wealth.rent', source: 'plan minimum' },
  { id: 'medical.condition', source: 'plan minimum; apps/api/src/modules/families/documents.service.ts' },
  { id: 'medical.evacuated', source: 'plan minimum; apps/api/src/modules/families/documents.service.ts' },
];

export const LOCKED_IDS: ReadonlySet<string> = new Set(FORM_QUESTIONS.filter((q) => q.locked).map((q) => q.id));

const label = z.string().max(200);
export const FormOverridesSchema = z.record(z.string().min(1).max(100), z.object({ labelEn: label.optional(), labelAr: label.optional(), required: z.boolean().optional() }).strict());
export type FormOverrides = z.infer<typeof FormOverridesSchema>;

export type ResolvedQuestion = { labelEn: string; labelAr: string; required: boolean; locked: boolean; conditional?: true };

/** The catalog merged with a country's overrides. Blank labels keep the default; locked questions keep their required flag. */
export function resolveForm(overrides: FormOverrides): Record<string, ResolvedQuestion> {
  const out: Record<string, ResolvedQuestion> = {};
  for (const q of FORM_QUESTIONS) {
    const o = Object.prototype.hasOwnProperty.call(overrides, q.id) ? overrides[q.id] : undefined;
    out[q.id] = {
      labelEn: o?.labelEn?.trim() || q.labelEn,
      labelAr: o?.labelAr?.trim() || q.labelAr,
      required: q.locked ? q.required : (o?.required ?? q.required),
      locked: !!q.locked,
      ...(q.locked?.conditional ? { conditional: true as const } : {}),
    };
  }
  return out;
}

/** Whether a question must be answered now. A conditional question is required only when the person has income or assets. */
export const isRequiredNow = (q: ResolvedQuestion, ctx: { hasWealth: '' | 'yes' | 'no' }): boolean => (q.conditional ? ctx.hasWealth === 'yes' : q.required);
