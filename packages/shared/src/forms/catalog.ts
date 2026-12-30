import { z } from 'zod';

/**
 * The intake questions an admin may re-word or make optional, per country (Phase 5a). Only `labelEn`, `labelAr` and `required`
 * are editable. Consent, privacy and wakalah wording is not here. Defaults are today's strings: the staff intake's as the base,
 * and `publicDefault` where the public apply form differs, so nothing changes until an admin edits something.
 * Staff defaults equal what makeValidatedIntakeSchema enforces today; public defaults equal the apply form's checks.
 * Locked means only that an admin can't make the question optional where its default is required.
 */
export type FormSection = 'household' | 'members' | 'contact' | 'income' | 'medical';
export type FormName = 'public' | 'staff';
/** conditional: required only when another answer is Yes. conditionalOn names it (default hasWealth). */
export type ConditionalOn = 'hasWealth' | 'evacuated';
export type LockReason = { en: string; ar: string; conditional?: true; conditionalOn?: ConditionalOn };
export type FormQuestion = {
  id: string;
  section: FormSection;
  /** The forms that ask it today; empty: no form asks it yet, but the lock already applies. */
  forms: FormName[];
  labelEn: string;
  labelAr: string;
  required: boolean;
  locked?: LockReason;
  /** Where the public form differs from staff intake today: its label and required flag (staff values are the base). */
  publicDefault?: { labelEn?: string; labelAr?: string; required?: boolean };
};

const DUPLICATE: LockReason = { en: 'Used to find families that are already registered.', ar: 'يُستخدم لاكتشاف الأسر المسجلة مسبقًا.' };
const ID_NUMBER: LockReason = {
  en: 'Used to find families that are already registered. Staff always enter it, or why there is none; this setting is for the public application.',
  ar: 'يُستخدم لاكتشاف الأسر المسجلة مسبقًا. يُدخله الموظفون دائمًا أو يذكرون سبب عدم وجوده، وهذا الإعداد يخص طلب التقديم العام.',
};
const IDENTITY: LockReason = { en: 'Used to find registered families, and on the digital ID and messages.', ar: 'يُستخدم لاكتشاف الأسر المسجلة، وفي الهوية الرقمية والرسائل.' };
const ZAKAT: LockReason = { en: 'Used to assess zakat eligibility.', ar: 'يُستخدم لتقييم استحقاق الزكاة.' };
const ELIGIBILITY: LockReason = { en: 'Used by eligibility rules and reports.', ar: 'تستخدمه قواعد الاستحقاق والتقارير.' };

export const FORM_QUESTIONS: ReadonlyArray<FormQuestion> = [
  // household
  // locked: apps/api/src/modules/zakat/assessments.service.ts, packages/shared/src/zakat-resolve.ts (family type decides the guardian rule)
  { id: 'familyType', section: 'household', forms: ['public', 'staff'], labelEn: 'Which describes this family?', labelAr: 'ما الذي يصف هذه الأسرة؟', required: true, locked: ZAKAT,
    publicDefault: { labelEn: 'Which describes your household?', labelAr: 'أي وصف ينطبق على أسرتك؟' } },
  // locked: plan minimum (Phase 5a global constraints); no code reader found by the grep
  { id: 'governorate', section: 'household', forms: ['public', 'staff'], labelEn: 'Governorate / city', labelAr: 'المحافظة / المدينة', required: true, locked: ELIGIBILITY,
    publicDefault: { labelEn: 'Governorate or city', labelAr: 'المحافظة أو المدينة' } },
  { id: 'area', section: 'household', forms: ['public', 'staff'], labelEn: 'Area / neighbourhood', labelAr: 'المنطقة / الحي', required: true,
    publicDefault: { labelEn: 'Area or neighbourhood', labelAr: 'المنطقة أو الحي' } },
  // Apartment/unit number lives in the address details. locked: plan minimum. Optional on the public form today, and stays so.
  { id: 'details', section: 'household', forms: ['public', 'staff'], labelEn: 'Street, building, floor, apartment', labelAr: 'الشارع والمبنى والطابق والشقة', required: false, locked: ELIGIBILITY,
    publicDefault: { labelEn: 'Address details (optional)', labelAr: 'تفاصيل العنوان (اختياري)' } },
  { id: 'housing', section: 'household', forms: ['public', 'staff'], labelEn: 'Current living situation', labelAr: 'وضع السكن الحالي', required: true,
    publicDefault: { labelEn: 'Where does your family live now?', labelAr: 'أين تسكن أسرتك الآن؟' } },

  // members
  // locked: apps/api/src/modules/families/intake.service.ts (findDuplicates, name+dob), apps/api/src/modules/families/digital-id.service.ts
  { id: 'member.name', section: 'members', forms: ['public', 'staff'], labelEn: 'Full name', labelAr: 'الاسم الكامل', required: true, locked: IDENTITY },
  // locked: apps/api/src/modules/families/intake.service.ts (name+dob), apps/api/src/modules/zakat/assessments.service.ts (age)
  { id: 'member.dob', section: 'members', forms: ['public', 'staff'], labelEn: 'Date of birth', labelAr: 'تاريخ الميلاد', required: true, locked: DUPLICATE },
  // locked: plan minimum; packages/shared/src/family-units.ts (head and unit type)
  { id: 'member.gender', section: 'members', forms: ['public', 'staff'], labelEn: 'Sex', labelAr: 'الجنس', required: true, locked: ELIGIBILITY,
    publicDefault: { labelEn: 'Gender' } },
  // locked: apps/api/src/modules/families/intake.service.ts (findDuplicates, id_hmac). `required` is the public form's setting only: staff always
  // enter it, or why there is none (refineIntake). Kept optional here so that an admin can still choose for the public form.
  { id: 'member.idNumber', section: 'members', forms: ['public', 'staff'], labelEn: 'National ID / passport no.', labelAr: 'رقم الهوية / جواز السفر', required: false, locked: ID_NUMBER,
    publicDefault: { labelEn: 'ID number (optional)', labelAr: 'رقم الهوية (اختياري)' } },
  { id: 'member.role', section: 'members', forms: ['public', 'staff'], labelEn: 'Relationship to the main applicant', labelAr: 'الصلة بمقدّم الطلب الرئيسي', required: true,
    publicDefault: { labelEn: 'Relationship', labelAr: 'صلة القرابة' } },
  { id: 'member.schooling', section: 'members', forms: ['public', 'staff'], labelEn: 'Schooling', labelAr: 'التعليم', required: false,
    publicDefault: { labelEn: 'In school?', labelAr: 'هل يدرس؟' } },
  { id: 'member.maritalStatus', section: 'members', forms: ['staff'], labelEn: 'Marital status', labelAr: 'الحالة الاجتماعية', required: false },
  // locked: packages/shared/src/zakat-engine.ts (assessAdult)
  { id: 'member.muslim', section: 'members', forms: ['staff'], labelEn: 'Is this person Muslim?', labelAr: 'هل هذا الشخص مسلم؟', required: true, locked: ZAKAT },
  // locked: packages/shared/src/zakat-engine.ts (assessAdult), packages/shared/src/zakat-resolve.ts
  { id: 'member.sayyid', section: 'members', forms: ['staff'], labelEn: 'Is this person Sayyid / Sharif (descendant of the Prophet)?', labelAr: 'هل هذا الشخص سيد / شريف (من نسل النبي ﷺ)؟', required: true, locked: ZAKAT },

  // contact
  // locked: apps/api/src/modules/families/intake.service.ts (findDuplicates, phone), apps/api/src/modules/families/digital-id.service.ts,
  // apps/worker/src/jobs/send-household-message.ts
  { id: 'phone', section: 'contact', forms: ['public', 'staff'], labelEn: 'Phone number', labelAr: 'رقم الهاتف', required: false, locked: IDENTITY,
    publicDefault: { labelEn: 'Mobile number', labelAr: 'رقم الجوال', required: true } },
  { id: 'email', section: 'contact', forms: ['public'], labelEn: 'Email (optional)', labelAr: 'البريد الإلكتروني (اختياري)', required: false },

  // income. The wealth amounts are asked only when the person has income or assets (hasWealth yes): "required" means required when shown.
  // locked: packages/shared/src/zakat-engine.ts (assessAdult: no wealth answer is wealth_missing)
  { id: 'member.hasWealth', section: 'income', forms: ['staff'], labelEn: 'Does this person have any income or assets?', labelAr: 'هل لدى هذا الشخص دخل أو أصول؟', required: false, locked: ZAKAT },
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
  { id: 'medical.condition', section: 'medical', forms: ['staff'], labelEn: 'Condition / diagnosis', labelAr: 'الحالة / التشخيص', required: false, locked: ELIGIBILITY },
  { id: 'medical.urgency', section: 'medical', forms: ['staff'], labelEn: 'Urgency', labelAr: 'درجة الاستعجال', required: true },
  // locked: plan minimum; medical_needs.evacuated read by apps/api/src/modules/families/documents.service.ts.
  // Staff intake asks it (a new question: no current string).
  { id: 'medical.evacuated', section: 'medical', forms: ['staff'], labelEn: 'Medically evacuated from Gaza?', labelAr: 'هل تم إجلاؤه طبيًا من غزة؟', required: true, locked: ELIGIBILITY },
  // locked, conditional: shown, and required, only when evacuated is Yes; read by the rule engine (months since evacuation).
  { id: 'medical.evacuatedOn', section: 'medical', forms: ['staff'], labelEn: 'Date of evacuation', labelAr: 'تاريخ الإجلاء', required: false,
    locked: { en: 'Required whenever the person was evacuated. Used by tag and program rules.', ar: 'مطلوب كلما تم إجلاء الشخص. تستخدمه قواعد الوسوم والبرامج.', conditional: true, conditionalOn: 'evacuated' } },

  // housing: who else lives in the same home (a new question; read by same-home matching, no form asks it yet)
  { id: 'housing.sharesWith', section: 'household', forms: [], labelEn: 'Shares the home with another family?', labelAr: 'هل يشارك السكن مع أسرة أخرى؟', required: false },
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
  { id: 'medical.evacuatedOn', source: 'packages/shared/src/rules/facts.ts (conditional)' },
];

export const LOCKED_IDS: ReadonlySet<string> = new Set(FORM_QUESTIONS.filter((q) => q.locked).map((q) => q.id));

const label = z.string().max(200);
export const FormOverridesSchema = z.record(z.string().min(1).max(100), z.object({ labelEn: label.optional(), labelAr: label.optional(), required: z.boolean().optional() }).strict());
export type FormOverrides = z.infer<typeof FormOverridesSchema>;

/** Why a question is locked by a rule: shown in form settings as "Used by the tag 'X'" / "Used by the program 'Y'". */
export type QuestionUse = { kind: 'tag' | 'program'; nameEn: string; nameAr: string };
export type QuestionUses = Record<string, QuestionUse[]>;

export type ResolvedQuestion = {
  labelEn: string; labelAr: string; required: boolean; locked: boolean; conditional?: true; conditionalOn?: ConditionalOn; usedBy?: QuestionUse[];
};

/**
 * The catalog merged with a country's overrides, for one form. Blank labels keep the default. A locked question whose default
 * for that form is required stays required; a conditional one is never unconditionally required.
 * `usedBy` (form settings only; the public form has no access to rules): a question a tag or program rule reads is locked too,
 * with the rules as its reason.
 */
export function resolveForm(overrides: FormOverrides, form: FormName, usedBy: QuestionUses = {}): Record<string, ResolvedQuestion> {
  const out: Record<string, ResolvedQuestion> = {};
  for (const q of FORM_QUESTIONS) {
    const d = form === 'public' ? { ...q, ...q.publicDefault } : q;
    const o = Object.prototype.hasOwnProperty.call(overrides, q.id) ? overrides[q.id] : undefined;
    const uses = Object.prototype.hasOwnProperty.call(usedBy, q.id) ? usedBy[q.id]! : [];
    const locked = !!q.locked || uses.length > 0;
    const required = q.locked?.conditional ? false : (locked && d.required) || (o?.required ?? d.required);
    out[q.id] = {
      labelEn: o?.labelEn?.trim() || d.labelEn,
      labelAr: o?.labelAr?.trim() || d.labelAr,
      required,
      locked,
      ...(uses.length ? { usedBy: uses } : {}),
      ...(q.locked?.conditional ? { conditional: true as const, conditionalOn: q.locked.conditionalOn ?? 'hasWealth' } : {}),
    };
  }
  return out;
}

/** Whether a question must be answered now. A conditional question is required only when the answer it depends on is Yes. */
export type YesNo = '' | 'yes' | 'no';
export const isRequiredNow = (q: ResolvedQuestion, ctx: { hasWealth?: YesNo; evacuated?: YesNo }): boolean =>
  q.conditional ? ctx[q.conditionalOn ?? 'hasWealth'] === 'yes' : q.required;
