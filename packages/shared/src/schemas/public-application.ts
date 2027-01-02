import { z } from 'zod';
import {
  DOC_MISSING_REASONS, fullName, HOUSING, INTAKE_MEDICAL_URGENCY, intakeProblems, isValidIdNumber, PARENT_STATUS, SCHOOLING, TRI,
  CASH_REQUIRED, CHILD_NOT_YOUNGER, EVACUATION_DATE_FUTURE, EVACUATION_DATE_REQUIRED, MONTHLY_INCOME_REQUIRED, type IntakeInput,
} from './families';
import { DOCUMENT_CONTENT_TYPES, MAX_DOCUMENT_BYTES } from './documents';
import { resolveForm, type FormOverrides } from '../forms/catalog';
import {
  CHILDREN_DIFFER, DATE_IN_FUTURE, intakeFamilyFacts, intakePersonFacts, keptAnswers, MAX_AID_ENTRIES, MAX_ANSWER, MORE_ADULTS_THAN_COUNTED, NO_AID_LISTED, NOBODY_NAMED, NOT_A_CHOICE, NOT_A_COUNT,
} from '../forms/intake-answers';
import { INTAKE_QUESTION, isAsked, type DocumentAnswer, type IntakeFacts, type IntakeScope } from '../forms/intake-questions';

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

export const PUBLIC_FAMILY_TYPES = ['single_mother', 'single_father', 'two_parents', 'kin', 'nonkin', 'no_children', 'elderly'] as const;
/** A caretaker looks after children who are not their own, related (`kin`) or not (`nonkin`). */
export const inCare = (d: { familyType?: string | undefined }): boolean => d.familyType === 'kin' || d.familyType === 'nonkin';
/** A caretaker is asked only for the children in their care: every child on their form gets the father of those children, so an own child would be recorded wrongly. */
export const askedOnForm = (d: { familyType?: string | undefined }, question: string): boolean => question !== 'ownChildren' || !inCare(d);
export const PUBLIC_MEMBER_ROLES = ['head', 'spouse', 'child', 'other_adult'] as const;
/** Each person's relation to the applicant (the same list as the staff form). `role` says whether it is an adult's or a child's. */
export const PUBLIC_ADULT_RELATIONS = ['husband', 'wife', 'co_wife', 'father', 'mother', 'brother', 'sister', 'father_in_law', 'mother_in_law', 'son_in_law', 'daughter_in_law', 'other_male_relative', 'other_female_relative'] as const;
export const PUBLIC_CHILD_RELATIONS = ['son', 'daughter', 'stepchild', 'grandchild', 'niece_nephew', 'sibling', 'cousin', 'other_child_relative', 'not_related'] as const;
export const PUBLIC_WEALTH_FIELDS = ['monthlyIncome', 'cash', 'gold', 'silver', 'otherAssets', 'owedToThem', 'debts'] as const;
export const CARE_LENGTHS = ['temporary', 'long_term'] as const;
export const PUBLIC_MAX_MEMBERS = 20;
/** The largest draft the server keeps: a bound on what an anonymous caller can store. */
export const PUBLIC_MAX_DRAFT_BYTES = 64 * 1024;

const text = (max: number) => z.string().trim().max(max);
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const key = z.string().trim().min(1).max(64);
/** Answers to the question list: known questions of one scope only. A medical answer is none of them, so a draft cannot hold one. */
const answersOf = (scope: IntakeScope, extra: readonly string[] = []) =>
  z.record(z.string().max(64), z.union([z.string().max(MAX_ANSWER), z.array(z.string().max(64)).max(20)]))
    .refine((a) => Object.keys(a).every((id) => { const q = INTAKE_QUESTION.get(id); return extra.includes(id) || (q?.scope === scope && q.type !== 'file'); }), 'unknown question');

/** One person in the draft. `idNumber` is write-only: the server seals it and the draft keeps `idLast4` for display. */
export const PublicMemberSchema = z.object({
  key,
  /** The name in one piece: an invitation's, or a draft from before the parts. It moves into the first box (currentDraft). */
  name: text(200).optional(),
  /** `grandfather` is no longer asked; a draft that has it keeps it. */
  nameParts: z.object({ first: text(200).optional(), father: text(200).optional(), grandfather: text(200).optional(), family: text(200).optional() }).strict().optional(),
  dob: z.union([isoDate, z.literal('')]).optional(),
  gender: z.enum(['male', 'female']).optional(),
  role: z.enum(PUBLIC_MEMBER_ROLES).optional(),
  relation: z.enum([...PUBLIC_ADULT_RELATIONS, ...PUBLIC_CHILD_RELATIONS]).optional(),
  schooling: z.enum(SCHOOLING).optional(),
  idNumber: text(40).optional(),
  idLast4: z.string().regex(/^[0-9A-Z]{4}$/).optional(),
  noIdReason: z.enum(DOC_MISSING_REASONS).optional(),
  /** Adults other than the applicant, whose number is the application's `phone`. */
  phone: text(40).optional(),
  maritalStatus: z.enum(['single', 'married', 'divorced', 'widowed']).optional(),
  muslim: z.enum(TRI).optional(),
  /** Adults. A child's follows the father. */
  sayyid: z.enum(TRI).optional(),
  hasWealth: z.enum(['yes', 'no']).optional(),
  wealth: z.object(Object.fromEntries(PUBLIC_WEALTH_FIELDS.map((k) => [k, text(20).optional()])) as Record<(typeof PUBLIC_WEALTH_FIELDS)[number], z.ZodOptional<z.ZodString>>).strict().optional(),
  /** A stepchild: the adult of the form who is their own parent, or 'none'. */
  parentKey: key.optional(),
  /** The own father of another child, when he is not on the form. `sameAs`: another child's key, or 'family'. */
  father: z.object({ sayyid: z.enum(TRI).optional(), status: z.enum(PARENT_STATUS).optional(), explanation: text(1000).optional(), sameAs: key.optional() }).strict().optional(),
  /** This person's consent. It starts ticked, so only `false` means it is not given. */
  agreed: z.boolean().optional(),
}).strict();
export type PublicMember = z.output<typeof PublicMemberSchema>;

/** A draft as it is saved: every field optional, nothing unknown, everything bounded. */
export const PublicDraftSchema = z.object({
  lang: z.enum(['ar', 'en']).optional(),
  step: z.number().int().min(0).max(3).optional(),
  familyType: z.enum(PUBLIC_FAMILY_TYPES).optional(),
  governorate: text(200).optional(),
  area: text(200).optional(),
  /** Older drafts only: the building questions took its place. */
  details: text(500).optional(),
  housing: z.enum(HOUSING).optional(),
  otherParentStatus: z.enum(PARENT_STATUS).optional(),
  otherParentExplanation: text(1000).optional(),
  fatherSayyid: z.enum(TRI).optional(),
  /** Caretaker families: the children's parents and the care. The father's Sayyid answer is `fatherSayyid`. */
  caretaker: z.object({
    relationship: text(100).optional(), description: text(2000).optional(), careSince: z.union([isoDate, z.literal('')]).optional(), expectedLength: z.enum(CARE_LENGTHS).optional(),
    fatherStatus: z.enum(PARENT_STATUS).optional(), fatherExplanation: text(1000).optional(), motherStatus: z.enum(PARENT_STATUS).optional(), motherExplanation: text(1000).optional(),
  }).strict().optional(),
  members: z.array(PublicMemberSchema).max(PUBLIC_MAX_MEMBERS).optional(),
  answers: z.object({
    family: answersOf('family').optional(),
    people: z.record(key, answersOf('person')).refine((p) => Object.keys(p).length <= 2 * PUBLIC_MAX_MEMBERS, 'too many people').optional(),
    aid: z.array(answersOf('aid', ['givenTo'])).max(MAX_AID_ENTRIES).optional(),
  }).strict().optional(),
  documents: z.array(z.object({
    personKey: key, question: z.string().max(64).refine((id) => INTAKE_QUESTION.get(id)?.type === 'file', 'unknown document'), state: z.enum(['file', 'missing']), reason: z.enum(DOC_MISSING_REASONS).optional(),
  }).strict()).max(200).optional(),
  phone: text(40).optional(),
  email: text(320).optional(),
  privacyAccepted: z.boolean().optional(),
  /** The wakalah box. It starts ticked, so only `false` means it is not accepted. */
  wakalahAccepted: z.boolean().optional(),
  whatsapp: z.boolean().optional(),
  sms: z.boolean().optional(),
  emailOptIn: z.boolean().optional(),
  /** The published form version the page loaded (sent with the saves; the server keeps the first and never stores it in the answers). */
  formVersion: z.number().int().positive().max(1_000_000).optional(),
}).strict();
export type PublicDraft = z.output<typeof PublicDraftSchema>;

/** The medical answers, for the people chosen. They travel with the submit only; the draft never holds them. */
export const PublicMedicalSchema = z.object({
  persons: z.array(z.object({
    personKey: key, condition: text(500).optional(), urgency: z.enum(INTAKE_MEDICAL_URGENCY).optional(),
    evacuated: z.boolean().optional(), evacuatedOn: isoDate.optional(), answers: answersOf('medical').optional(),
  }).strict()).max(PUBLIC_MAX_MEMBERS),
}).strict();
export type PublicMedical = z.output<typeof PublicMedicalSchema>;

const RELATION_GENDER: Partial<Record<string, 'male' | 'female'>> = {
  husband: 'male', wife: 'female', co_wife: 'female', father: 'male', mother: 'female', brother: 'male', sister: 'female', father_in_law: 'male', mother_in_law: 'female',
  son_in_law: 'male', daughter_in_law: 'female', other_male_relative: 'male', other_female_relative: 'female', son: 'male', daughter: 'female',
};
const HEAD_GENDER: Partial<Record<string, 'male' | 'female'>> = { single_mother: 'female', single_father: 'male', two_parents: 'male' };
/** What the family type and the relation already say about somebody's sex, so it is not asked. */
export const knownGender = (d: Pick<PublicDraft, 'familyType'>, m: PublicMember): 'male' | 'female' | undefined =>
  m.role === 'head' ? HEAD_GENDER[d.familyType ?? ''] : RELATION_GENDER[m.relation ?? ''];

/**
 * A draft in today's shape. An older one has the name in one piece, a role without the relation, and the address in one line; and what the
 * family type or the relation settles about a person is filled in. Running it again changes nothing.
 */
export function currentDraft(d: PublicDraft): PublicDraft {
  const { details, ...rest } = d;
  const family = rest.answers?.family;
  return {
    ...rest,
    ...(details?.trim() && !family?.buildingName ? { answers: { ...rest.answers, family: { ...family, buildingName: details } } } : {}),
    ...(rest.members ? { members: rest.members.map((x) => {
      const { name, ...m } = x;
      const relation = m.relation ?? (m.role === 'spouse' ? (rest.familyType !== 'two_parents' && m.gender === 'male' ? 'husband' : 'wife') : m.role === 'child' && m.gender && !inCare(rest) ? (m.gender === 'male' ? 'son' : 'daughter') : undefined);
      const now: PublicMember = {
        ...m, ...(name !== undefined && !m.nameParts ? { nameParts: { first: name } } : {}), ...(relation ? { relation } : {}),
        ...(m.role === 'spouse' || m.role === 'other_adult' ? { role: relation === 'wife' || relation === 'husband' ? 'spouse' as const : 'other_adult' as const } : {}),
      };
      const gender = knownGender(rest, now);
      const married = rest.familyType === 'two_parents' && (now.role === 'head' || now.role === 'spouse');
      return { ...now, ...(gender ? { gender } : {}), ...(married ? { maritalStatus: 'married' as const } : {}) };
    }) } : {}),
  };
}

/** Arabic letters in the name: it goes in the Arabic name field, otherwise in the English one. */
const hasArabic = (s: string): boolean => /[\u0600-\u06ff]/.test(s);

const ROLE: Partial<Record<string, string>> = { husband: 'spouse', wife: 'spouse', father: 'parent', mother: 'parent', brother: 'sibling', sister: 'sibling' };
const OWN_UNIT = ['father', 'mother', 'father_in_law', 'mother_in_law'];
/** In a caretaker family every child is in the family's care, whatever the relation (as on the staff form). */
const roleOf = (d: PublicDraft, m: PublicMember): string | undefined =>
  m.role === 'head' ? 'head'
    : m.role === 'child' ? (inCare(d) || m.relation === undefined || m.relation === 'son' || m.relation === 'daughter' ? 'child' : 'other_child')
    : m.role === undefined ? undefined : ROLE[m.relation ?? ''] ?? (m.role === 'spouse' ? 'spouse' : 'other_adult');
const blank = (v: unknown): boolean => v === undefined || v === null || v === '' || (typeof v === 'string' && v.trim() === '');
const given = <T extends Record<string, unknown>>(o: T): Partial<T> => Object.fromEntries(Object.entries(o).filter(([, v]) => !blank(v))) as Partial<T>;
const hasId = (m: PublicMember): boolean => !!m.idLast4 || !!m.idNumber?.trim();

/** The country the application is for, and what the page or the server knows beside the draft. */
export interface PublicFormContext {
  /** Some questions are for one country only. */
  country: string;
  /** Whether the country asks who came from Gaza. Left out: Egypt only. */
  gazaArrival?: boolean | undefined;
  currency: string;
  phoneCode?: string | undefined;
  /** The wakalah wording the family saw (its label). */
  wakalahVersion?: string | undefined;
  medical?: PublicMedical | undefined;
}

/**
 * The staff intake shape of a draft (not yet parsed: makeValidatedIntakeSchema does that, so the public form is held to the staff rules).
 * Sealed ID numbers travel beside it in `_ids`, never in this object, and the medical answers only when the caller gives them. The family
 * accepts the wakalah wording here; the terms of each person's wakalah are recorded by staff later (`wakalahDeferred`).
 */
export function toIntakeInput(draft: PublicDraft, c: PublicFormContext, wordingVersion: string = PUBLIC_WORDING_VERSION): Record<string, unknown> {
  return shape(currentDraft(draft), c, wordingVersion, false);
}

/** `raw`: with the answers exactly as they are, for deciding which questions show. */
function shape(d: PublicDraft, c: PublicFormContext, wordingVersion: string, raw: boolean): Record<string, unknown> {
  const members = d.members ?? [];
  const head = members.find((m) => m.role === 'head');
  const single = d.familyType === 'single_mother' || d.familyType === 'single_father';
  const ticked = { whatsapp: d.whatsapp === true, sms: d.sms === true, email: false };
  const care = inCare(d);
  const fatherSayyid = d.familyType === 'single_mother' || care ? d.fatherSayyid : head?.sayyid;
  const status = (s: string | undefined, explanation: string | undefined) => (s ? { status: { status: s, ...given({ explanation }) } } : {});
  const parentStatus = (at: string, s: string | undefined, explanation: string | undefined) => (s ? { [at]: status(s, explanation).status } : {});
  const ownParents = (m: PublicMember): Record<string, unknown> => {
    if (roleOf(d, m) !== 'other_child' || (m.relation === 'stepchild' && !m.parentKey)) return {};
    const parent = m.relation === 'stepchild' ? members.find((x) => x.key === m.parentKey && x.role !== 'child') : undefined;
    if (parent?.gender === 'male') return { parentKey: parent.key };
    const same = m.father?.sameAs;
    const src = same === 'family' ? { sayyid: d.fatherSayyid, status: d.otherParentStatus, explanation: d.otherParentExplanation } : members.find((x) => x.key === same)?.father ?? m.father;
    return { ...(parent ? { parentKey: parent.key } : {}), father: { ...given({ sayyid: src?.sayyid }), ...status(src?.status, src?.explanation) }, ...(same ? { sameFatherAs: same } : {}) };
  };
  const wealth = (m: PublicMember): Record<string, string> | undefined => {
    if (!m.hasWealth) return undefined;
    // a blank income or cash after Yes stays blank (it is refused), never 0
    return { currency: c.currency, ...Object.fromEntries(PUBLIC_WEALTH_FIELDS.map((k) => {
      const v = m.wealth?.[k]?.trim();
      return [k, m.hasWealth === 'no' ? '0' : v || (k === 'monthlyIncome' || k === 'cash' ? '' : '0')];
    })) };
  };
  const base: Record<string, unknown> = {
    ...given({ familyType: d.familyType, housing: d.housing }),
    units: [{
      key: 'u1',
      headKey: head?.key ?? '',
      members: members.map((m) => {
        const child = m.role === 'child';
        const name = fullName(m.nameParts ?? {});
        const parts = given({ ...m.nameParts });
        return {
          key: m.key,
          ...(name ? (hasArabic(name) ? { nameArParts: parts } : { nameEnParts: parts }) : {}),
          ...given({
            dob: m.dob, gender: m.gender, roleInHousehold: roleOf(d, m), relationToHead: m.role === 'head' ? undefined : m.relation,
            noIdReason: hasId(m) ? undefined : m.noIdReason, phone: m.role === 'head' ? d.phone : m.phone, maritalStatus: m.maritalStatus, muslim: m.muslim, sayyid: child ? fatherSayyid : m.sayyid,
          }),
          ...(m.hasWealth ? { wealth: wealth(m) } : {}),
          ...(d.familyType === 'two_parents' && OWN_UNIT.includes(m.relation ?? '') ? { ownUnit: true } : {}),
          ...(child && d.answers?.people?.[m.key]?.childrenHere === 'yes' ? { hasChildrenWithThem: true } : {}),
        };
      }),
    }],
    address: given({ governorate: d.governorate, area: d.area }),
    children: members.filter((m) => m.role === 'child').map((m) => ({ personKey: m.key, ...given({ schooling: m.schooling }), ...ownParents(m) })),
    ...(single ? { fatherDetails: { ...(d.familyType === 'single_mother' ? given({ sayyid: d.fatherSayyid }) : {}), ...status(d.otherParentStatus, d.otherParentExplanation) } } : {}),
    ...(care ? { caretaker: {
      related: d.familyType === 'kin',
      ...given(d.familyType === 'kin' ? { relationship: d.caretaker?.relationship } : { description: d.caretaker?.description }),
      ...given({ careSince: d.caretaker?.careSince, expectedLength: d.caretaker?.expectedLength }),
      ...parentStatus('fatherStatus', d.caretaker?.fatherStatus, d.caretaker?.fatherExplanation), ...parentStatus('motherStatus', d.caretaker?.motherStatus, d.caretaker?.motherExplanation),
    } } : {}),
    preferredLanguage: d.lang ?? 'ar',
    consent: {
      privacyNoticeVersion: wordingVersion,
      wakalahWordingVersion: c.wakalahVersion ?? 'not_loaded',
      wakalahAcknowledged: d.wakalahAccepted === true,
      wakalahDeferred: true,
      privacyAcknowledged: d.privacyAccepted === true,
      perPerson: members.map((m) => ({
        personKey: m.key,
        agreed: m.agreed === true,
        messaging: m.key === head?.key && (ticked.whatsapp || ticked.sms) ? { ...ticked, wordingVersion } : { whatsapp: false, sms: false, email: false },
      })),
    },
  };
  const all = { family: d.answers?.family ?? {}, people: Object.fromEntries(members.map((m) => [m.key, d.answers?.people?.[m.key] ?? {}])), aid: d.answers?.aid ?? [] };
  if (raw) return { ...base, answers: all, documents: [] };

  const facts = factsIn({ ...base, answers: all } as unknown as IntakeInput, c);
  const family = keptAnswers('family', facts.family, all.family);
  if (care && facts.family.hasChildren === 'yes') family.ownChildren = '0'; // not asked (askedOnForm)
  const kept = {
    family,
    people: Object.fromEntries(members.map((m) => [m.key, keptAnswers('person', facts.person(m.key), all.people[m.key])] as const).filter(([, a]) => Object.keys(a).length > 0)),
    aid: all.family.aidReceived === 'yes' ? all.aid.map((a) => ({ ...keptAnswers('aid', a, a), ...given({ givenTo: a.givenTo }) })) : [],
  };
  const documents: DocumentAnswer[] = (d.documents ?? []).filter((x) => {
    const q = INTAKE_QUESTION.get(x.question);
    return !!q && members.some((m) => m.key === x.personKey) && (q.scope === 'family' ? x.personKey === head?.key && isAsked(q, facts.family) : isAsked(q, facts.person(x.personKey)));
  });
  const medical = c.medical && kept.family.medicalNeed === 'yes'
    ? { persons: c.medical.persons.map(({ evacuated, evacuatedOn, ...p }) => ({
        personKey: p.personKey, condition: p.condition?.trim() ?? '', urgency: p.urgency ?? 'routine',
        // not asked in Gaza
        ...(c.country === 'GZ' || evacuated === undefined ? {} : { evacuated, ...(evacuated && evacuatedOn ? { evacuatedOn } : {}) }),
        answers: keptAnswers('medical', { ...p.answers, country: c.country }, p.answers),
      })) }
    : undefined;
  return { ...base, answers: kept, documents, ...(medical ? { medical } : {}) };
}

function factsIn(v: IntakeInput, { country, gazaArrival }: PublicFormContext): { family: IntakeFacts; person: (key: string) => IntakeFacts } {
  const members = v.units.flatMap((u) => u.members);
  return {
    family: intakeFamilyFacts(v, country),
    person: (k) => { const m = members.find((x) => x.key === k); return m ? intakePersonFacts(v, { ...m, dob: m.dob ?? '' }, country, undefined, gazaArrival) : {}; },
  };
}
/** What decides which questions of the list a draft shows (askedNow). */
export const publicFacts = (draft: PublicDraft, c: PublicFormContext): ReturnType<typeof factsIn> =>
  factsIn(shape(draft, c, '', true) as unknown as IntakeInput, c);

/** What is wrong with an answer. The page has a text for each. */
export type PublicProblemCode =
  | 'required' | 'mustAccept' | 'mustAgree' | 'dobInvalid' | 'childNotYounger' | 'dateInvalid' | 'dateFuture' | 'phoneInvalid' | 'emailInvalid' | 'idInvalid' | 'countInvalid' | 'amountInvalid' | 'nameLong'
  | 'adultsCount' | 'childrenCount' | 'medicalWho' | 'aidList' | 'onePerson' | 'needChild' | 'noChildren' | 'needSpouse' | 'onlyOne' | 'invalid';
/** `field` is a path into the draft: `area`, `members.1.dob`, `answers.family.rent`, `answers.people.<key>.grade`, `answers.aid.0.amount`, `documents.<key>.photo`, `medical.<key>.treatment`. */
export interface PublicProblem { field: string; code: PublicProblemCode }

const CODES: Record<string, PublicProblemCode> = {
  required: 'required', Required: 'required', 'the other parent status is required': 'required', [NOT_A_CHOICE]: 'required', 'explain the status': 'required', [MONTHLY_INCOME_REQUIRED]: 'required', [CASH_REQUIRED]: 'required', [EVACUATION_DATE_REQUIRED]: 'required',
  [CHILD_NOT_YOUNGER]: 'childNotYounger', [DATE_IN_FUTURE]: 'dateFuture', [EVACUATION_DATE_FUTURE]: 'dateFuture', 'not a calendar date': 'dateInvalid', 'expected YYYY-MM-DD': 'dateInvalid',
  'invalid phone number': 'phoneInvalid', [NOT_A_COUNT]: 'countInvalid', 'expected a non-negative decimal amount': 'amountInvalid',
  [MORE_ADULTS_THAN_COUNTED]: 'adultsCount', [CHILDREN_DIFFER]: 'childrenCount', [NOBODY_NAMED]: 'medicalWho', [NO_AID_LISTED]: 'aidList',
  'exactly one member must have the role head': 'onePerson', 'at least one child is required': 'needChild', 'a two-parent family needs the wife': 'needSpouse', 'elderly is one person living alone': 'onlyOne',
  'no_children has no children': 'noChildren', 'elderly has no children': 'noChildren',
};

/** The place in the draft of a place in the intake shape; undefined when it is only the echo of another problem. */
function draftField(path: ReadonlyArray<string | number>, d: PublicDraft, medical: PublicMedical | undefined): string[] {
  const [top, i, , mi, f, sub] = path;
  const members = d.members ?? [];
  // the number a caretaker is not asked: the one they gave is beside it
  if (top === 'answers' && path[2] === 'ownChildren' && inCare(d)) return ['answers.family.otherChildren'];
  if (top === 'units') {
    if (typeof mi !== 'number') return ['members'];
    const m = members[mi];
    const at = (x: string) => [`members.${mi}.${x}`];
    if (f === 'nameArParts' || f === 'nameEnParts') return sub ? at(`nameParts.${sub}`) : [...at('nameParts.first'), ...at('nameParts.family')];
    if (f === 'relationToHead' || f === 'roleInHousehold') return at('relation');
    if (f === 'phone') return m?.role === 'head' ? ['phone'] : at('phone');
    if (f === 'sayyid' && m?.role === 'child') return d.familyType === 'single_mother' || inCare(d) ? ['fatherSayyid'] : [`members.${members.findIndex((x) => x.role === 'head')}.sayyid`];
    if (f === 'wealth') return at(sub ? `wealth.${sub}` : 'hasWealth');
    return f === undefined ? ['members'] : at(String(f));
  }
  if (top === 'children') {
    const kid = members.filter((m) => m.role === 'child')[Number(i)];
    const rest = path.slice(2).join('.').replace('father.status.explanation', 'father.explanation').replace('father.status.status', 'father.status');
    return kid ? [`members.${members.indexOf(kid)}.${rest}`] : ['members'];
  }
  if (top === 'address') return [String(i ?? 'governorate')];
  if (top === 'fatherDetails') return [path.at(-1) === 'explanation' ? 'otherParentExplanation' : path[1] === 'sayyid' ? 'fatherSayyid' : 'otherParentStatus'];
  if (top === 'caretaker') return [path.at(-1) === 'explanation' ? `caretaker.${String(i).replace('Status', 'Explanation')}` : path.join('.')];
  if (top === 'consent') return [i === 'wakalahAcknowledged' ? 'wakalahAccepted' : 'privacyAccepted'];
  if (top === 'medical') {
    const person = typeof path[2] === 'number' ? medical?.persons[path[2]] : undefined;
    return [person ? `medical.${person.personKey}.${path.at(-1)}` : 'medical'];
  }
  return [path.join('.')];
}

/**
 * Everything that keeps a draft from being sent, named by its place in the draft: the same rules as the staff form and the server's own
 * check of a submit, so the page can send the family to each question. `overrides` are the draft's form version (none: today's form).
 */
export function draftProblems(draft: PublicDraft, c: PublicFormContext & { overrides?: FormOverrides | undefined; familyEmailAllowed?: boolean | undefined; asOf?: Date | undefined }): PublicProblem[] {
  const d = currentDraft(draft);
  const asOf = c.asOf ?? new Date();
  const today = asOf.toISOString().slice(0, 10);
  const members = d.members ?? [];
  const resolved = resolveForm(c.overrides ?? {}, 'public');
  const found: PublicProblem[] = [];
  const seen = new Set<string>();
  const add = (field: string, code: PublicProblemCode) => { if (!seen.has(field)) { seen.add(field); found.push({ field, code }); } };

  members.forEach((m, i) => {
    if (m.dob && (m.dob < '1900-01-01' || m.dob > today)) add(`members.${i}.dob`, 'dobInvalid');
    if (m.idNumber?.trim() && !isValidIdNumber(m.idNumber)) add(`members.${i}.idNumber`, 'idInvalid');
    else if (m.role !== 'child' && !hasId(m) && !m.noIdReason && resolved['member.idNumber']?.required) add(`members.${i}.idNumber`, 'required');
  });
  const ids = new Set(members.filter(hasId).map((m) => m.key));
  for (const p of intakeProblems(toIntakeInput(d, c), { phoneCode: c.phoneCode, resolved, sealedIdKeys: ids, asOf, list: { country: c.country, medical: true, gazaArrival: c.gazaArrival } })) {
    // without the family type nothing is known yet about who must be there
    if (p.path[0] === 'units' && p.path.length < 5 && !d.familyType) continue;
    const at = String(p.path.at(-1));
    for (const field of draftField(p.path, d, c.medical)) {
      const code = p.path[0] === 'consent' ? 'mustAccept' : at === 'dob' && CODES[p.message] === 'dateInvalid' ? 'dobInvalid' : CODES[p.message] ?? (field.includes('.nameParts.') ? 'nameLong' : /^(Invalid enum|Expected)/.test(p.message) ? 'required' : field.includes('.wealth.') ? 'amountInvalid' : 'invalid');
      add(field, code);
    }
  }
  members.forEach((m, i) => { if (m.agreed !== true) add(`members.${i}.agreed`, 'mustAgree'); });
  if (d.wakalahAccepted !== true) add('wakalahAccepted', 'mustAgree');
  if (c.familyEmailAllowed) {
    const email = d.email?.trim();
    if (!email) { if (resolved.email?.required) add('email', 'required'); } else if (!PUBLIC_EMAIL.test(email)) add('email', 'emailInvalid');
  }
  return found;
}
export const PUBLIC_EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** POST /api/public/apply/:cc/submit. `wakalahVersion` is the wording the page showed. */
export const PublicSubmitSchema = z.object({
  submitKey: z.string().uuid(),
  turnstileToken: z.string().min(1).max(4096),
  wakalahVersion: z.string().trim().min(1).max(50),
  medical: PublicMedicalSchema.optional(),
}).strict();
export type PublicSubmitInput = z.output<typeof PublicSubmitSchema>;

/** A document the application promised: which question, of which person. The server knows the person and the document type. */
export interface PublicUploadSlot { personKey: string; question: string }
/** The questions that take several files, and how many. */
export const PUBLIC_SEVERAL_FILES: readonly string[] = ['damagePhotos', 'otherDocuments'];
export const PUBLIC_MAX_FILES = 5;
/** How long after the submit its files may still be sent. */
export const PUBLIC_UPLOAD_HOURS = 2;

/** POST /api/public/apply/:cc/upload */
export const PublicUploadSchema = z.object({
  submitKey: z.string().uuid(), personKey: key, question: z.string().min(1).max(64), contentType: z.enum(DOCUMENT_CONTENT_TYPES), size: z.number().int().min(1).max(MAX_DOCUMENT_BYTES),
}).strict();
export type PublicUploadInput = z.output<typeof PublicUploadSchema>;
/** POST /api/public/apply/:cc/upload/confirm. `last`: the page has nothing more to send, so the application closes for this browser. */
export const PublicUploadConfirmSchema = z.object({ submitKey: z.string().uuid(), documentId: z.string().uuid().optional(), last: z.boolean().optional() }).strict();
export type PublicUploadConfirmInput = z.output<typeof PublicUploadConfirmSchema>;

/** How long the private link to send missing documents works (the emails say so too). */
export const UPLOAD_LINK_DAYS = 14;
const linkToken = z.string().min(1).max(200);
/** POST /api/public/apply/documents/open, /upload and /confirm: the code of the link is always in the body. */
export const UploadLinkOpenSchema = z.object({ token: linkToken }).strict();
export type UploadLinkOpenInput = z.output<typeof UploadLinkOpenSchema>;
/** POST /api/public/apply/email/open and /stop (the unsubscribe link of a family email; the same body): the email's language, and whether its address is stopped. */
export interface EmailStopView { language: 'ar' | 'en'; stopped: boolean }
export const UploadLinkFileSchema = z.object({ token: linkToken, documentId: z.string().uuid(), contentType: z.enum(DOCUMENT_CONTENT_TYPES), size: z.number().int().min(1).max(MAX_DOCUMENT_BYTES) }).strict();
export type UploadLinkFileInput = z.output<typeof UploadLinkFileSchema>;
export const UploadLinkConfirmSchema = z.object({ token: linkToken, documentId: z.string().uuid() }).strict();
export type UploadLinkConfirmInput = z.output<typeof UploadLinkConfirmSchema>;
/** What the page is told: the kind of each missing document and the first name of the person it is for. */
export interface UploadLinkView {
  language: 'ar' | 'en'; helpline: string | null;
  documents: Array<{ id: string; name: { ar: string; en: string }; person: { ar: string; en: string } }>;
}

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
