import type { ConditionOp } from './engine';

export type FieldDef = { id: string; labelEn: string; labelAr: string; type: 'text' | 'number' | 'boolean' | 'list'; ops: ConditionOp[]; questionId?: string };

const OPS_IS: ConditionOp[] = ['is', 'is_one_of'];
const OPS_NUM: ConditionOp[] = ['at_most', 'more_than', 'is'];
const OPS_LIST: ConditionOp[] = ['includes', 'does_not_include'];

export const PERSON_FIELDS: ReadonlyArray<FieldDef> = [
  { id: 'sex', labelEn: 'Sex', labelAr: 'الجنس', type: 'text', ops: OPS_IS, questionId: 'member.gender' },
  { id: 'marital', labelEn: 'Marital status', labelAr: 'الحالة الاجتماعية', type: 'text', ops: OPS_IS, questionId: 'member.maritalStatus' },
  { id: 'ageYears', labelEn: 'Age in years', labelAr: 'العمر بالسنوات', type: 'number', ops: OPS_NUM, questionId: 'member.dob' },
  { id: 'hasCondition', labelEn: 'Has a medical condition', labelAr: 'لديه حالة طبية', type: 'boolean', ops: ['is'], questionId: 'medical.condition' },
  { id: 'conditions', labelEn: 'Medical conditions', labelAr: 'الحالات الطبية', type: 'list', ops: OPS_LIST, questionId: 'medical.condition' },
  { id: 'evacuated', labelEn: 'Medically evacuated', labelAr: 'تم إجلاؤه طبيًا', type: 'boolean', ops: ['is'], questionId: 'medical.evacuated' },
  { id: 'monthsSinceEvacuation', labelEn: 'Months since evacuation', labelAr: 'أشهر منذ الإجلاء', type: 'number', ops: OPS_NUM, questionId: 'medical.evacuatedOn' },
  { id: 'urgency', labelEn: 'Medical urgency', labelAr: 'درجة الاستعجال الطبي', type: 'text', ops: OPS_IS, questionId: 'medical.urgency' },
  // No intake question records the parents' status (person_relations is filled by staff edits), so these lock no question.
  { id: 'fatherDeceased', labelEn: 'Father is deceased', labelAr: 'الأب متوفى', type: 'boolean', ops: ['is'] },
  { id: 'motherStatus', labelEn: 'Mother status', labelAr: 'حالة الأم', type: 'text', ops: OPS_IS },
  { id: 'role', labelEn: 'Relationship to the main applicant', labelAr: 'الصلة بمقدّم الطلب الرئيسي', type: 'text', ops: OPS_IS, questionId: 'member.role' },
];

export const HOUSEHOLD_FIELDS: ReadonlyArray<FieldDef> = [
  { id: 'familyType', labelEn: 'Family type', labelAr: 'نوع الأسرة', type: 'text', ops: OPS_IS, questionId: 'familyType' },
  { id: 'governorate', labelEn: 'Governorate', labelAr: 'المحافظة', type: 'text', ops: OPS_IS, questionId: 'governorate' },
  { id: 'memberCount', labelEn: 'Number of members', labelAr: 'عدد الأفراد', type: 'number', ops: OPS_NUM },
  { id: 'housing', labelEn: 'Housing situation', labelAr: 'وضع السكن', type: 'text', ops: OPS_IS, questionId: 'housing' },
  // Two answers in one, because every condition must hold: renting now, or displaced and would rent if helped.
  { id: 'needsRent', labelEn: 'Rents, or is displaced and would rent', labelAr: 'تستأجر سكنًا، أو نازحة وترغب في الاستئجار', type: 'boolean', ops: ['is'], questionId: 'housing' },
  { id: 'anyCondition', labelEn: 'Anyone has a medical condition', labelAr: 'لدى أحد الأفراد حالة طبية', type: 'boolean', ops: ['is'], questionId: 'medical.condition' },
  { id: 'highestUrgency', labelEn: 'Highest medical urgency', labelAr: 'أعلى درجة استعجال طبي', type: 'text', ops: OPS_IS, questionId: 'medical.urgency' },
  { id: 'headTags', labelEn: 'Tags of the head of household', labelAr: 'وسوم رب الأسرة', type: 'list', ops: OPS_LIST },
  { id: 'tags', labelEn: 'Tags on any member', labelAr: 'وسوم أي فرد', type: 'list', ops: OPS_LIST },
  { id: 'enrolments', labelEn: 'Programs enrolled in', labelAr: 'البرامج المسجل بها', type: 'list', ops: OPS_LIST },
];

export type RulePersonInput = {
  id: string;
  gender?: string | null;
  maritalStatus?: string | null;
  dob?: string | Date | null;
  role?: string | null;
  /** Condition terms known to match (the medical reader returns only the terms rules ask about). */
  conditions?: string[] | null;
  /** Whether any condition is recorded; when absent it is read from `conditions`. */
  hasCondition?: boolean | null;
  evacuated?: boolean | null;
  evacuatedOn?: string | Date | null;
  fatherStatus?: string | null;
  motherStatus?: string | null;
  urgency?: string | null;
};
/** `anyCondition` and `highestUrgency` are null when the reader may not see medical answers (unknown, never no). */
export type RuleHouseholdInput = {
  familyType?: string | null; governorate?: string | null; memberCount?: number | null;
  housing?: string | null; wouldRent?: boolean | null; anyCondition?: boolean | null; highestUrgency?: string | null; headId?: string | null;
};
export type RuleEnrollmentInput = { programId: string; status: string };

const toDate = (d: string | Date): Date => (d instanceof Date ? d : new Date(d));

/** Whole years between two dates, counted on calendar dates in UTC. */
function wholeYears(from: Date, to: Date): number {
  let y = to.getUTCFullYear() - from.getUTCFullYear();
  if (to.getUTCMonth() < from.getUTCMonth() || (to.getUTCMonth() === from.getUTCMonth() && to.getUTCDate() < from.getUTCDate())) y -= 1;
  return y;
}
function wholeMonths(from: Date, to: Date): number {
  let m = (to.getUTCFullYear() - from.getUTCFullYear()) * 12 + (to.getUTCMonth() - from.getUTCMonth());
  if (to.getUTCDate() < from.getUTCDate()) m -= 1;
  return m;
}

/** Facts about one person. A fact that is not known is null, so a rule on it reads as unknown, never as no. */
export function personFacts(p: RulePersonInput, _household: RuleHouseholdInput, asOf: Date): Record<string, unknown> {
  const conds = p.conditions ?? null;
  const evacOn = p.evacuatedOn ? toDate(p.evacuatedOn) : null;
  return {
    sex: p.gender ?? null,
    marital: p.maritalStatus ?? null,
    ageYears: p.dob ? wholeYears(toDate(p.dob), asOf) : null,
    hasCondition: p.hasCondition !== undefined ? p.hasCondition : conds === null ? null : conds.length > 0,
    conditions: conds,
    evacuated: p.evacuated ?? null,
    monthsSinceEvacuation: evacOn ? Math.max(0, wholeMonths(evacOn, asOf)) : null,
    fatherDeceased: p.fatherStatus == null ? null : p.fatherStatus === 'deceased',
    motherStatus: p.motherStatus ?? null,
    urgency: p.urgency ?? null,
    role: p.role ?? null,
  };
}

/** Unknown (null) while a displaced family has not been asked "Would you rent?", so nobody is ruled out by a question never asked. */
const needsRent = (h: RuleHouseholdInput): boolean | null =>
  (h.housing == null ? null : h.housing === 'renting' ? true : h.housing === 'displaced' ? h.wouldRent ?? null : false);

/** Facts about a household. `tags` are the tag ids held by any member; `enrolments` the programs it holds a live place in. */
export function householdFacts(h: RuleHouseholdInput, tagsByPerson: Record<string, string[]>, enrollments: RuleEnrollmentInput[]): Record<string, unknown> {
  const tags = [...new Set(Object.values(tagsByPerson).flat())];
  const enrolments = enrollments.filter((e) => e.status === 'active' || e.status === 'waiting_list').map((e) => e.programId);
  return {
    familyType: h.familyType ?? null,
    governorate: h.governorate ?? null,
    memberCount: h.memberCount ?? null,
    housing: h.housing ?? null,
    needsRent: needsRent(h),
    anyCondition: h.anyCondition ?? null,
    highestUrgency: h.highestUrgency ?? null,
    headTags: h.headId ? (tagsByPerson[h.headId] ?? []) : null,
    tags,
    enrolments,
  };
}

/**
 * The facts a denied program suggestion is remembered by, as text: while they stay the same it is not suggested again. Medical answers
 * and the programs the family is in are left out: the first must not reach a table every reviewer can read, and a decision on another program is not news.
 */
export function suggestionFactsKey(facts: Record<string, unknown>): string {
  const sorted = (v: unknown) => (Array.isArray(v) ? [...v].sort() : v ?? null);
  const keys = ['familyType', 'governorate', 'memberCount', 'housing', 'headTags', 'tags'];
  // only when it says more than `housing` does: the text of every other family, and so its denials, stays as it was
  if (facts.housing === 'displaced' && typeof facts.needsRent === 'boolean') keys.push('needsRent');
  return JSON.stringify(keys.map((k) => sorted(facts[k])));
}

/** The form questions a list of conditions reads (fields without a question, such as tags, add none). */
export function ruleQuestionIds(conds: ReadonlyArray<{ field: string }>, scope: 'person' | 'household'): string[] {
  const fields = scope === 'person' ? PERSON_FIELDS : HOUSEHOLD_FIELDS;
  const ids = conds.map((c) => fields.find((f) => f.id === c.field)?.questionId).filter((q): q is string => !!q);
  return [...new Set(ids)];
}

/** Medical urgency from least to most urgent; the household's highest is the last one any member has. */
export const URGENCY_ORDER = ['routine', 'ongoing', 'urgent', 'critical'] as const;

/** Rule fields that read medical answers. Saving or activating a rule on them needs `medical` (rule_medical_forbidden). */
export const MEDICAL_RULE_FIELDS: ReadonlyArray<string> = ['hasCondition', 'conditions', 'evacuated', 'monthsSinceEvacuation', 'urgency', 'anyCondition', 'highestUrgency'];
export const usesMedicalField = (conds: ReadonlyArray<{ field: string }>): boolean => conds.some((c) => MEDICAL_RULE_FIELDS.includes(c.field));
