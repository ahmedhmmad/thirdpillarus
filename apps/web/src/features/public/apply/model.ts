import { canonicalId } from '@bms/shared/src/schemas/families';
import { currentDraft, draftProblems, toIntakeInput, type PublicFormContext, type PublicProblem } from '@bms/shared/src/schemas/public-application';
import { INTAKE_QUESTION } from '@bms/shared/src/forms/intake-questions';
import type { Draft, FormOverrides, Lang, Member, Role } from './types';
import { t, tt, type StringKey } from './strings';

/** What is wrong, by the field's path in the draft (`members.1.dob`, `answers.family.rent`): a string key the page words in the current language. */
export type Errors = Record<string, StringKey>;
export type Problem = { field: string; code: StringKey };

/** The name parts the page asks for (`grandfather` is kept in older drafts, not asked). */
export const ASKED_NAME_PARTS = ['first', 'father', 'family'] as const;

let counter = 0;
/** A key unique within the form (they only link members to answers on the server). */
export const newKey = (): string => `m${Date.now().toString(36)}${(counter += 1).toString(36)}`;
export const newMember = (role: Role, over: Partial<Member> = {}): Member => ({ key: newKey(), role, ...over });
export const memberName = (m: Member): string => (['first', 'father', 'grandfather', 'family'] as const).map((p) => m.nameParts?.[p]?.trim() ?? '').filter(Boolean).join(' ');

/** A draft in today's shape. The first person is always the applicant, and a two-parent family has the wife: the form starts with them. */
export function prepared(d: Draft): Draft {
  let members = d.members ?? [];
  if (!members.some((m) => m.role === 'head')) members = [newMember('head'), ...members];
  if (d.familyType === 'two_parents' && !members.some((m) => m.role === 'spouse' || m.relation === 'wife')) {
    const at = members.findIndex((m) => m.role === 'head') + 1;
    members = [...members.slice(0, at), newMember('spouse', { relation: 'wife' }), ...members.slice(at)];
  }
  return currentDraft({ ...d, members });
}

/** What the page calls a person: the name, or their number on the form. */
export const personLabel = (d: Draft, m: Member, lang: Lang): string =>
  memberName(m) || (m.role === 'head' ? t(lang, 'youShort') : t(lang, 'person', { n: (d.members ?? []).indexOf(m) + 1 }));

/** Old enough to have married (the age from which the server may give somebody a family of their own). */
export function fifteen(dob: string | undefined, today = new Date()): boolean {
  if (!dob) return false;
  const d = new Date(today);
  d.setUTCFullYear(d.getUTCFullYear() - 15);
  return dob <= d.toISOString().slice(0, 10);
}

/** The record with one entry set, or taken out when there is no value. */
export function withEntry<T>(record: Record<string, T> | undefined, id: string, value: T | undefined): Record<string, T> {
  const rest = Object.fromEntries(Object.entries(record ?? {}).filter(([k]) => k !== id)) as Record<string, T>;
  return value === undefined ? rest : { ...rest, [id]: value };
}

export const docKey = (personKey: string, question: string): string => `${personKey}.${question}`;

export interface CheckContext extends PublicFormContext {
  /** Whether "displaced, shelter or tent" is offered. Left out: yes. */
  displacedHousing?: boolean | undefined;
  overrides?: FormOverrides;
  familyEmailAllowed?: boolean;
  /** The files in the page's memory, by docKey: a reload loses them, and then the family chooses them again. */
  files: Record<string, readonly unknown[]>;
}

/** Everything that keeps the application from being sent: the server's own rules, and the files that are no longer here. */
export function problemsOf(draft: Draft, c: CheckContext): Problem[] {
  const found: Problem[] = draftProblems(draft, c) satisfies PublicProblem[];
  // only the documents still asked for: one behind another answer is not on the page to be chosen again
  for (const d of toIntakeInput(draft, c).documents as NonNullable<Draft['documents']>) {
    if (d.state !== 'file' || c.files[docKey(d.personKey, d.question)]?.length) continue;
    found.push({ field: `documents.${d.personKey}.${d.question}`, code: 'fileAgain' });
  }
  return found;
}

/** The step a problem is put right on. The numbers of adults and children are compared with the people, so they show beside the people. */
export function stepOf(p: { field: string; code?: string }): number {
  const [top, second, third] = p.field.split('.');
  if (p.code === 'adultsCount') return 1;
  if (['phone', 'email', 'privacyAccepted', 'wakalahAccepted'].includes(top!) || (top === 'members' && third === 'agreed')) return 2;
  if (top === 'members' || top === 'medical' || second === 'people' || second === 'aid') return 1;
  const q = INTAKE_QUESTION.get(third ?? '');
  if (top === 'documents') return q?.scope === 'family' ? 0 : 1;
  return q && ['children', 'medical', 'aid'].includes(q.block) ? 1 : 0;
}

export const errorsOf = (problems: readonly Problem[]): Errors => Object.fromEntries([...problems].reverse().map((p) => [p.field, p.code]));

/** A question's label: the version's own wording when it has one, otherwise today's. */
export const labelIn = (overrides: FormOverrides, id: string, lang: Lang, today: string): string =>
  overrides[id]?.[lang === 'ar' ? 'labelAr' : 'labelEn']?.trim() || today;

type Label = (id: string, today: string) => string;
/** The words of a field for the list of what is still needed: "Omar: Date of birth". */
export function fieldLabel(field: string, d: Draft, lang: Lang, label: Label): string {
  const s = tt(lang);
  const parts = field.split('.');
  const [top, second] = parts;
  const last = parts.at(-1)!;
  const members = d.members ?? [];
  const asked = INTAKE_QUESTION.get(last)?.label[lang];
  const of = (m: Member | undefined, what: string): string => (m ? t(lang, 'ofPerson', { name: personLabel(d, m, lang), what }) : what);
  if (top === 'members' && second !== undefined) {
    const m = members[Number(second)];
    const own: Record<string, string> = {
      first: s.nameParts.first, father: s.nameParts.father, family: s.nameParts.family, relation: label('member.role', t(lang, 'role')), dob: label('member.dob', t(lang, 'dob')), gender: label('member.gender', t(lang, 'gender')),
      idNumber: label('member.idNumber', t(lang, 'idNumber')), phone: label('phone', t(lang, 'phone')), maritalStatus: label('member.maritalStatus', t(lang, 'marital')), muslim: label('member.muslim', t(lang, 'muslim')),
      sayyid: label('member.sayyid', t(lang, 'sayyid')), hasWealth: label('member.hasWealth', t(lang, 'hasWealth')), schooling: label('member.schooling', t(lang, 'school')), parentKey: t(lang, 'stepParent'), agreed: t(lang, 'consentPeople'), explanation: t(lang, 'explain'),
      ...s.wealth,
    };
    if (parts[2] === 'father' && last === 'sayyid') return of(m, t(lang, 'fatherSayyid'));
    if (parts[2] === 'father' && last === 'status') return of(m, t(lang, 'fatherStatus'));
    return of(m, own[last] ?? last);
  }
  if (top === 'documents' || second === 'people') return of(asked && INTAKE_QUESTION.get(last)?.scope === 'family' ? undefined : members.find((m) => m.key === (top === 'documents' ? second : parts[2])), asked ?? last);
  if (top === 'medical') {
    const own: Record<string, string> = { condition: label('medical.condition', t(lang, 'condition')), evacuated: label('medical.evacuated', t(lang, 'evacuated')), evacuatedOn: label('medical.evacuatedOn', t(lang, 'evacuatedOn')) };
    return second === undefined ? t(lang, 'medicalWhoLabel') : of(members.find((m) => m.key === second), own[last] ?? asked ?? last);
  }
  if (field === 'answers.aid') return t(lang, 'aidTitle');
  if (second === 'aid') return t(lang, 'ofPerson', { name: t(lang, 'aidEntry', { n: Number(parts[2]) + 1 }), what: asked ?? last });
  if (asked) return asked;
  if (top === 'caretaker') {
    const care: Record<string, string> = { ...s.care, fatherStatus: s.otherParent.single_mother, motherStatus: s.otherParent.single_father };
    return care[last] ?? t(lang, 'explain');
  }
  const own: Record<string, string> = {
    familyType: label('familyType', t(lang, 'familyType')), governorate: label('governorate', t(lang, 'governorate')), area: label('area', t(lang, 'area')), housing: label('housing', t(lang, 'housing')),
    otherParentStatus: s.otherParent[d.familyType === 'single_father' ? 'single_father' : 'single_mother'], otherParentExplanation: t(lang, 'explain'), fatherSayyid: t(lang, 'fatherSayyid'),
    phone: label('phone', t(lang, 'phone')), email: label('email', t(lang, 'email')), privacyAccepted: t(lang, 'privacyLabel'), wakalahAccepted: t(lang, 'wakalahTitle'), members: s.steps[1]!,
  };
  return own[field] ?? field;
}

/** The last four characters of an ID number, for showing after it has been sent to the server. */
export const last4 = (s: string): string => canonicalId(s).slice(-4);
