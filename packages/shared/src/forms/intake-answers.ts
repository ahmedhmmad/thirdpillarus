import { normalizeDigits } from '../digits';
import { ageOn } from '../family-units';
import { normalizePhone } from '../phone';
import type { IntakeInput } from '../schemas/families';
import {
  askedNow, INTAKE_CHOICES, INTAKE_QUESTIONS, isAsked, isNeeded,
  type DocumentAnswer, type IntakeAnswer, type IntakeAnswers, type IntakeFacts, type IntakeQuestion, type IntakeScope,
} from './intake-questions';

/** The rules of the question list (intake-questions.ts) applied to a whole registration. */

export const DATE_IN_FUTURE = 'the date cannot be in the future';
export const NOT_A_COUNT = 'expected a whole number from 0 to 99';
export const NOT_A_CHOICE = 'not one of the choices';
export const MORE_ADULTS_THAN_COUNTED = 'more adults on the form than the number given';
export const CHILDREN_DIFFER = 'the children on the form differ from the numbers given';
export const NOBODY_NAMED = 'name who needs medical support';
export const NO_AID_LISTED = 'list the aid received';
export const MAX_ANSWER = 1000;
export const MAX_AID_ENTRIES = 20;

export interface IntakeRules {
  /** The country code (EG, GZ, WB): some questions are for one country only. */
  country: string;
  /** Whether the country asks who came from Gaza. Left out: Egypt only. */
  gazaArrival?: boolean | undefined;
  /** Whether the answers of the medical section are part of this form (the submitter may hold them). */
  medical: boolean;
  /** Whether a question of the form settings is required. */
  required: (id: string) => boolean;
  phoneCode?: string | undefined;
  /** The day the answers were given. */
  asOf?: Date | undefined;
}
type Member = IntakeInput['units'][number]['members'][number];
type Bad = (path: (string | number)[], message: string) => void;

const CHILDLESS = ['no_children', 'elderly'];
const isChild = (m: Pick<Member, 'roleInHousehold'>) => m.roleInHousehold === 'child' || m.roleInHousehold === 'other_child';
const yesNo = (b: boolean) => (b ? 'yes' : 'no');
export const applicantKey = (v: Pick<IntakeInput, 'units'>): string => v.units[0]?.headKey ?? '';

/** What the family's questions depend on. */
export function intakeFamilyFacts(v: IntakeInput, country: string): IntakeFacts {
  return {
    ...v.answers?.family,
    country, familyType: v.familyType, housing: v.housing, hasChildren: yesNo(!CHILDLESS.includes(v.familyType)),
    fatherStatus: v.fatherDetails?.status?.status,
  };
}

/** Whether the own father of a child is on the form, is asked about here, or is the father already given for another child. */
export function ownFather(v: IntakeInput, m: Member): 'none' | 'unset' | 'onform' | 'shared' | 'ask' {
  if (m.roleInHousehold !== 'other_child' || v.familyType === 'kin' || v.familyType === 'nonkin') return 'none';
  const c = v.children.find((x) => x.personKey === m.key);
  if (m.relationToHead === 'stepchild') {
    const parent = v.units.flatMap((u) => u.members).find((x) => x.key === c?.parentKey);
    if (parent?.gender === 'male') return 'onform';
    if (!parent && !c?.father) return 'unset';
  }
  return c?.sameFatherAs ? 'shared' : 'ask';
}

/** What the questions about one person depend on. */
export function intakePersonFacts(v: IntakeInput, m: Member, country: string, asOf: Date = new Date(), gazaArrival: boolean = country === 'EG'): IntakeFacts {
  const child = isChild(m);
  const c = v.children.find((x) => x.personKey === m.key);
  const own = ownFather(v, m);
  const status = !child ? undefined
    : own === 'ask' || own === 'shared' ? c?.father?.status?.status
    : own === 'none' ? (v.caretaker?.fatherStatus ?? v.fatherDetails?.status)?.status
    : undefined;
  const everMarried = child && /^\d{4}-\d\d-\d\d$/.test(m.dob) && ageOn(m.dob, asOf) >= 15 && !!m.maritalStatus && m.maritalStatus !== 'single';
  return {
    ...v.answers?.people?.[m.key],
    country, gazaArrival: yesNo(gazaArrival), familyType: v.familyType, role: child ? 'child' : m.key === applicantKey(v) ? 'applicant' : 'adult',
    maritalStatus: m.maritalStatus, schooling: c?.schooling, noIdNumber: yesNo(!!m.noIdReason && !m.idNumber),
    ownFather: own, fatherStatus: v.familyType === 'single_father' ? undefined : status, orphan: yesNo(v.familyType !== 'single_father' && status === 'deceased'),
    everMarried: yesNo(everMarried),
    ownFamily: yesNo(everMarried && (m.maritalStatus === 'married' || m.hasChildrenWithThem === true || Number(m.wealth?.monthlyIncome ?? 0) > 0)),
  };
}

const blank = (a: IntakeAnswer | undefined): boolean => a === undefined || (typeof a === 'string' ? a.trim() === '' : a.length === 0);

/** What is wrong with a given answer, or undefined. A blank one is not wrong here: whether it is needed is another question. */
export function answerProblem(q: IntakeQuestion, a: IntakeAnswer | undefined, rules: Pick<IntakeRules, 'phoneCode' | 'asOf'>): string | undefined {
  if (blank(a)) return undefined;
  const choices = q.choices ? INTAKE_CHOICES[q.choices]! : {};
  const chosen = (x: string) => Object.prototype.hasOwnProperty.call(choices, x);
  if (q.type === 'multi') return Array.isArray(a) && a.every(chosen) && new Set(a).size === a.length ? undefined : NOT_A_CHOICE;
  if (typeof a !== 'string') return NOT_A_CHOICE;
  const s = normalizeDigits(a.trim());
  switch (q.type) {
    case 'choice': return chosen(s) ? undefined : NOT_A_CHOICE;
    case 'count': return /^\d{1,2}$/.test(s) ? undefined : NOT_A_COUNT;
    case 'amount': return /^\d{1,12}(\.\d{1,2})?$/.test(s) ? undefined : 'expected a non-negative decimal amount';
    case 'phone': return normalizePhone(s, rules.phoneCode) ? undefined : 'invalid phone number';
    case 'date': {
      const d = new Date(`${s}T00:00:00Z`);
      if (!/^\d{4}-\d\d-\d\d$/.test(s) || Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s) return 'not a calendar date';
      return s > (rules.asOf ?? new Date()).toISOString().slice(0, 10) ? DATE_IN_FUTURE : undefined;
    }
    default: return undefined;
  }
}

const fileAnswer = (v: IntakeInput, personKey: string, question: string): DocumentAnswer | undefined =>
  v.documents.find((d) => d.personKey === personKey && d.question === question);

/** Reports every question of the list, and every setting-driven fixed question, that is missing or answered wrongly. */
export function checkAnswers(v: IntakeInput, rules: IntakeRules, bad: Bad): void {
  const members = v.units.flatMap((u) => u.members);
  const applicant = applicantKey(v);
  const check = (scope: IntakeScope, facts: IntakeFacts, answers: IntakeAnswers | undefined, at: (string | number)[], owner: string) => {
    for (const q of askedNow(scope, facts)) {
      if (q.type === 'file') {
        const d = fileAnswer(v, owner, q.id);
        const answered = d && (d.state === 'file' || d.reason);
        if (d ? !answered : isNeeded(q, facts)) bad(['documents', owner, q.id], 'required');
        continue;
      }
      const a = answers?.[q.id];
      const problem = answerProblem(q, a, rules);
      if (problem) bad([...at, q.id], problem);
      else if (blank(a) && isNeeded(q, facts)) bad([...at, q.id], 'required');
    }
  };

  const family = intakeFamilyFacts(v, rules.country);
  check('family', family, v.answers.family, ['answers', 'family'], applicant);

  const count = (id: string) => (/^\d+$/.test(String(family[id] ?? '')) ? Number(family[id]) : undefined);
  const adults = members.filter((m) => !isChild(m)).length;
  const inHome = count('adultsInHome');
  if (inHome !== undefined && inHome < adults) bad(['answers', 'family', 'adultsInHome'], MORE_ADULTS_THAN_COUNTED);
  const own = count('ownChildren');
  const others = count('otherChildren');
  if (family.hasChildren === 'yes' && own !== undefined && others !== undefined && own + others !== members.length - adults) bad(['answers', 'family', 'ownChildren'], CHILDREN_DIFFER);

  v.units.forEach((u, ui) => u.members.forEach((m, mi) => {
    const at = (f: string) => ['units', ui, 'members', mi, f];
    const child = isChild(m);
    const ci = v.children.findIndex((c) => c.personKey === m.key);
    const c = v.children[ci];
    if (m.key !== applicant && !m.relationToHead && rules.required('member.role')) bad(at('relationToHead'), 'required');
    if (!child && !m.phone && rules.required('phone')) bad(at('phone'), 'required');
    if (!child && !m.maritalStatus && rules.required('member.maritalStatus')) bad(at('maritalStatus'), 'required');
    if (!m.wealth && rules.required('member.hasWealth')) bad(at('hasWealth'), 'required');
    if (child && !c?.schooling && rules.required('member.schooling')) bad(at('schooling'), 'required');
    const father = ownFather(v, m);
    if (father === 'unset') bad(['children', ci, 'parentKey'], 'required');
    if (father === 'ask') {
      if (!c?.father?.sayyid) bad(['children', ci, 'father', 'sayyid'], 'required');
      if (!c?.father?.status) bad(['children', ci, 'father', 'status'], 'required');
      else if (c.father.status.status === 'other' && !c.father.status.explanation) bad(['children', ci, 'father', 'status', 'explanation'], 'explain the status');
    }
    check('person', intakePersonFacts(v, m, rules.country, rules.asOf, rules.gazaArrival), v.answers.people[m.key], ['answers', 'people', m.key], m.key);
  }));

  // whoever is named is checked, also when the family's own answer says nobody needs support: what is named is saved
  if (rules.medical) {
    if (v.answers.family.medicalNeed === 'yes' && !v.medical?.persons.length) bad(['medical', 'persons'], NOBODY_NAMED);
    v.medical?.persons.forEach((p, i) => {
      if (!p.condition && rules.required('medical.condition')) bad(['medical', 'persons', i, 'condition'], 'required');
      check('medical', { ...p.answers, country: rules.country }, p.answers, ['medical', 'persons', i, 'answers'], p.personKey);
    });
  }

  if (v.answers.family.aidReceived === 'yes') {
    if (v.answers.aid.length === 0) bad(['answers', 'aid'], NO_AID_LISTED);
    v.answers.aid.forEach((entry, i) => {
      check('aid', entry, entry, ['answers', 'aid', i], applicant);
      if (typeof entry.givenTo === 'string' && entry.givenTo !== '' && !members.some((m) => m.key === entry.givenTo)) bad(['answers', 'aid', i, 'givenTo'], 'unknown person');
    });
  }
}

/** The answers worth keeping: asked, known to the list, trimmed, with Latin digits. Anything else a client sent is dropped. */
export function keptAnswers(scope: IntakeScope, facts: IntakeFacts, answers: IntakeAnswers | undefined): IntakeAnswers {
  const out: IntakeAnswers = {};
  for (const q of INTAKE_QUESTIONS) {
    if (q.scope !== scope || q.type === 'file' || !isAsked(q, facts)) continue;
    const a = answers?.[q.id];
    if (a === undefined || blank(a)) continue;
    out[q.id] = typeof a !== 'string' ? a : q.type === 'text' ? a.trim() : normalizeDigits(a.trim());
  }
  return out;
}

const UNIT_WORDS = { buildingNumber: ['building', 'مبنى'], floor: ['floor', 'طابق'], apartment: ['flat', 'شقة'], tent: ['tent', 'خيمة'], room: ['room', 'غرفة'] } as const;
/**
 * The address as one line, for lists, letters and the same-home matching, which tells a floor from a flat by the word before the number.
 * The words are in the script the family wrote; a part that already has its word ("flat 7") keeps it.
 */
export function addressLine(a: IntakeAnswers): string {
  const of = (id: string) => (typeof a[id] === 'string' ? (a[id] as string).trim() : '');
  const arabic = /[\u0600-\u06FF]/.test(['buildingName', 'buildingNumber', 'floor', 'apartment', 'shelterRoom'].map(of).join(''));
  const part = (id: string, unit: keyof typeof UNIT_WORDS) => {
    const v = of(id);
    return v !== '' && /^[A-Za-z]?[-\s]?[\d\u0660-\u0669]+[-\s]?[A-Za-z]?$/.test(v) ? `${UNIT_WORDS[unit][arabic ? 1 : 0]} ${v}` : v;
  };
  return [of('buildingName'), part('buildingNumber', 'buildingNumber'), part('floor', 'floor'), part('apartment', 'apartment'), part('shelterRoom', of('shelterType') === 'tent' ? 'tent' : 'room')]
    .filter((x) => x !== '').join(arabic ? '، ' : ', ');
}
