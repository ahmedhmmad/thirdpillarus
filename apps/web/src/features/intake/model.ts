import {
  ASKED_NAME_PARTS,
  intakeFamilyFacts,
  fullName,
  INTAKE_QUESTION,
  isAsked,
  isValidIdNumber,
  keptAnswers,
  intakePersonFacts,
  normalizeDigits,
  splitFamilyUnits,
  STAFF_INTAKE_PRIVACY_VERSION,
  STAFF_INTAKE_WHATSAPP_WORDING,
  type AskedNamePart,
  type ConsentMethod,
  type FamilyType,
  type IntakeAnswers,
  type IntakeFacts,
  type IntakeInput,
  type ParentStatus,
  type PlannedUnit,
  type Tri,
  type WakalahScope,
} from '@bms/shared';

export type TriAnswer = '' | Tri;
export type Gender = '' | 'male' | 'female';
export type Marital = '' | 'single' | 'married' | 'divorced' | 'widowed';

export interface WealthForm {
  monthlyIncome: string;
  cash: string;
  gold: string;
  silver: string;
  otherAssets: string;
  owedToThem: string;
  debts: string;
}
export const WEALTH_FIELDS = ['monthlyIncome', 'cash', 'gold', 'silver', 'otherAssets', 'owedToThem', 'debts'] as const;
const emptyWealth = (): WealthForm => ({ monthlyIncome: '', cash: '', gold: '', silver: '', otherAssets: '', owedToThem: '', debts: '' });

export interface WakalahForm {
  on: boolean;
  scopes: WakalahScope[];
  otherProject: string;
  consentMethod: '' | ConsentMethod;
  witnessName: string;
  witnessName2: string;
  validUntil: string;
}
export const emptyWakalah = (): WakalahForm => ({ on: false, scopes: [], otherProject: '', consentMethod: '', witnessName: '', witnessName2: '', validUntil: '' });

/** A name as typed, in its parts. */
export type NameForm = Record<AskedNamePart, string>;
const emptyName = (): NameForm => ({ first: '', father: '', family: '' });
/** A document of the list: attached, or why not. The files themselves are kept beside the form (useIntakeFiles). */
export interface DocForm { state: '' | 'file' | 'missing'; reason: string }
/** What a person on the form is called: the Arabic name, or else the English one. */
export const personName = (p: Pick<PersonForm, 'nameArParts' | 'nameEnParts'>): string => fullName(p.nameArParts) || fullName(p.nameEnParts);

export interface PersonForm {
  key: string;
  nameArParts: NameForm;
  nameEnParts: NameForm;
  dob: string;
  gender: Gender;
  /** As typed, Latin digits. Never sent until it is a valid ID number (see idState). */
  idNumber: string;
  /** The person has no ID number; the reason goes in its place. */
  noId: boolean;
  noIdReason: string;
  phone: string;
  maritalStatus: Marital;
  muslim: TriAnswer;
  sayyid: TriAnswer;
  hasWealth: '' | 'yes' | 'no';
  wealth: WealthForm;
  /** Relation to the applicant ('' for the applicant). */
  relation: string;
  /** Children: the child is the family's own child, or another child in the home. */
  kind: 'own' | 'other';
  schooling: '' | 'in_school' | 'not_in_school' | 'too_young' | 'university';
  ownUnit: boolean;
  /** The user toggled ownUnit themselves: the default is no longer recomputed. */
  ownUnitSet: boolean;
  attachedTo: string;
  /** Answers to the question list, by question id. */
  answers: IntakeAnswers;
  /** By question id. The applicant's hold the family's documents too. */
  docs: Record<string, DocForm>;
  /** A stepchild: the adult of the form who is their own parent, or 'none'. */
  parentKey: string;
  /** The own father of another child, when he is not on the form. */
  father: { sayyid: TriAnswer; status: StatusForm; sameAs: string };
}

export interface StatusForm {
  status: '' | ParentStatus;
  explanation: string;
}
/** One person's medical answers. `evacuated` is '' until answered; the date exists only for Yes. */
export interface MedicalForm { condition: string; urgency: string; evacuated: '' | 'yes' | 'no'; evacuatedOn: string; answers: IntakeAnswers }
export const newMedical = (): MedicalForm => ({ condition: '', urgency: 'routine', evacuated: '', evacuatedOn: '', answers: {} });

export interface IntakeForm {
  familyType: '' | FamilyType;
  adults: PersonForm[];
  children: PersonForm[];
  governorate: string;
  area: string;
  housing: string;
  /** Answers of the family to the question list, by question id. */
  answers: IntakeAnswers;
  aid: IntakeAnswers[];
  fatherSayyid: TriAnswer;
  father: StatusForm;
  caretaker: { relationship: string; mother: StatusForm; careSince: string; expectedLength: '' | 'temporary' | 'long_term'; description: string };
  /** personKey -> medical answers; a key present means the person needs medical support. */
  medical: Record<string, MedicalForm>;
  caseWorkerNotes: string;
  preferredLanguage: 'ar' | 'en';
  privacyAck: boolean;
  wakalahAck: boolean;
  /** Keys of the people who agreed: nobody to begin with. Each adult ticks for themselves, the head of the unit for its children. */
  agreed: string[];
  wakalah: Record<string, WakalahForm>;
  /** personKey -> the messaging boxes ticked for that person (staff confirm the person agreed; nothing ticked records nothing). */
  messaging: Record<string, { whatsapp: boolean; sms: boolean }>;
}

let counter = 0;
export const newKey = (prefix: string): string => `${prefix}${(counter += 1)}-${Math.random().toString(36).slice(2, 6)}`;

export function newPerson(prefix: string, over: Partial<PersonForm> = {}): PersonForm {
  return {
    key: newKey(prefix), nameArParts: emptyName(), nameEnParts: emptyName(), dob: '', gender: '', idNumber: '', noId: false, noIdReason: '', phone: '', maritalStatus: '', muslim: '', sayyid: '',
    hasWealth: '', wealth: emptyWealth(), relation: '', kind: 'own', schooling: '', ownUnit: false, ownUnitSet: false, attachedTo: '',
    answers: {}, docs: {}, parentKey: '', father: { sayyid: '', status: { status: '', explanation: '' }, sameAs: '' }, ...over,
  };
}

export function initialForm(): IntakeForm {
  return {
    familyType: '', adults: [newPerson('a')], children: [], governorate: '', area: '', housing: '', answers: {}, aid: [], fatherSayyid: '',
    father: { status: '', explanation: '' },
    caretaker: { relationship: '', mother: { status: '', explanation: '' }, careSince: '', expectedLength: '', description: '' },
    medical: {}, caseWorkerNotes: '', preferredLanguage: 'ar', privacyAck: false,
    // the wakalah and each person's consent start ticked (the owner's decision, 2026-12-30); both are still required
    wakalahAck: false, agreed: [], wakalah: {}, messaging: {},
  };
}

export const ADULT_RELATIONS = ['wife', 'co_wife', 'father', 'mother', 'brother', 'sister', 'father_in_law', 'mother_in_law', 'son_in_law', 'daughter_in_law', 'other_male_relative', 'other_female_relative'] as const;
/** A child's relation to the applicant. The first two are the family's own children. */
export const CHILD_RELATIONS = ['son', 'daughter', 'stepchild', 'grandchild', 'niece_nephew', 'sibling', 'cousin', 'other_child_relative', 'not_related'] as const;
const RELATION_GENDER: Record<string, 'male' | 'female'> = {
  husband: 'male', wife: 'female', co_wife: 'female', father: 'male', mother: 'female', brother: 'male', sister: 'female',
  father_in_law: 'male', mother_in_law: 'female', son_in_law: 'male', daughter_in_law: 'female', other_male_relative: 'male', other_female_relative: 'female',
};
export const relationGender = (relation: string): 'male' | 'female' | undefined => RELATION_GENDER[relation];
const RELATION_ROLE: Record<string, 'spouse' | 'parent' | 'sibling' | 'other_adult'> = {
  husband: 'spouse', wife: 'spouse', co_wife: 'other_adult', father: 'parent', mother: 'parent', brother: 'sibling', sister: 'sibling',
};
const SPLITTING_RELATIONS = ['father', 'mother', 'father_in_law', 'mother_in_law'];
/** Parents and in-laws of a two-parent family default to their own unit, because the server only splits them when marked. */
export const defaultOwnUnit = (familyType: string, relation: string): boolean => familyType === 'two_parents' && SPLITTING_RELATIONS.includes(relation);

/** In a caretaker family every child is in the family's care, whatever the relation. */
export function setChildRelation(f: IntakeForm, key: string, relation: string): IntakeForm {
  const own = relation === '' || relation === 'son' || relation === 'daughter' || f.familyType === 'kin' || f.familyType === 'nonkin';
  const gender = relation === 'son' ? 'male' as const : relation === 'daughter' ? 'female' as const : undefined;
  return { ...f, children: f.children.map((c) => (c.key === key ? { ...c, relation, kind: own ? 'own' : 'other', ...(gender ? { gender } : {}), ...(relation === 'stepchild' ? {} : { parentKey: '' }) } : c)) };
}

export function setRelation(form: IntakeForm, key: string, relation: string): IntakeForm {
  const gender = relationGender(relation);
  return {
    ...form,
    adults: form.adults.map((a) =>
      a.key !== key
        ? a
        : { ...a, relation, ...(gender ? { gender } : {}), ...(a.ownUnitSet ? {} : { ownUnit: defaultOwnUnit(form.familyType, relation) }), ...(relation === 'wife' && form.familyType === 'two_parents' ? { maritalStatus: 'married' as const } : {}) },
    ),
  };
}

/** Picking a family type fixes the applicant's sex (single mother: female) and shapes the adults and children. */
export function applyFamilyType(form: IntakeForm, familyType: FamilyType): IntakeForm {
  const [first, ...others] = form.adults;
  let applicant = first ?? newPerson('a');
  let adults = others;
  if (familyType === 'single_mother') applicant = { ...applicant, gender: 'female' };
  if (familyType === 'single_father') applicant = { ...applicant, gender: 'male' };
  if (familyType === 'two_parents') {
    applicant = { ...applicant, gender: 'male', maritalStatus: 'married' };
    if (!adults.some((a) => a.relation === 'wife')) adults = [newPerson('a', { relation: 'wife', gender: 'female', maritalStatus: 'married' }), ...adults];
  } else {
    adults = adults.filter((a) => a.relation !== 'wife' && a.relation !== 'co_wife');
  }
  if (familyType === 'elderly') adults = [];
  const children = familyType === 'no_children' || familyType === 'elderly' ? [] : form.children;
  // ownUnit defaults follow the family type, except for people whose box the user ticked or unticked.
  adults = adults.map((a) => (a.ownUnitSet ? a : { ...a, ownUnit: defaultOwnUnit(familyType, a.relation) }));
  const care = familyType === 'kin' || familyType === 'nonkin';
  return { ...form, familyType, adults: [applicant, ...adults], children: children.map((c) => ({ ...c, kind: care || ['', 'son', 'daughter'].includes(c.relation) ? 'own' as const : 'other' as const })) };
}

/** Takes a person off the form, with everything that points at them. */
export function removePerson(f: IntakeForm, key: string): IntakeForm {
  const medical = Object.fromEntries(Object.entries(f.medical).filter(([k]) => k !== key));
  const clean = (p: PersonForm): PersonForm => ({ ...p, attachedTo: p.attachedTo === key ? '' : p.attachedTo, parentKey: p.parentKey === key ? '' : p.parentKey, father: p.father.sameAs === key ? { ...p.father, sameAs: '' } : p.father });
  return {
    ...f, medical, adults: f.adults.filter((p) => p.key !== key).map(clean), children: f.children.filter((p) => p.key !== key).map(clean),
    agreed: f.agreed.filter((k) => k !== key), aid: f.aid.map((a) => (a.givenTo === key ? { ...a, givenTo: '' } : a)),
  };
}

export const allPeople = (f: IntakeForm): PersonForm[] => [...f.adults, ...f.children];

// ---- ID numbers -------------------------------------------------------------------------------------------------

/** The shared rule (same as the server's canonicalIdNumber): 5 to 32 digits or letters. */
export function idState(raw: string): 'empty' | 'valid' | 'invalid' {
  const typed = raw.trim();
  if (typed === '') return 'empty';
  return isValidIdNumber(typed) ? 'valid' : 'invalid';
}

// ---- payload ----------------------------------------------------------------------------------------------------

const BLANK = new Set(['', undefined, null]);
const omitBlank = <T extends Record<string, unknown>>(o: T): Partial<T> => Object.fromEntries(Object.entries(o).filter(([, v]) => !BLANK.has(v as never))) as Partial<T>;

export interface PayloadContext {
  currency: string;
  /** The country code: some questions are for one country only. */
  country: string;
  /** Whether the country asks who came from Gaza. Left out: Egypt only. */
  gazaArrival?: boolean | undefined;
  /** Include `medical` only for a user who holds the permission. */
  includeMedical: boolean;
  /** For autosave: leave out an ID that is not yet valid (the server answers 422 for it). Submit validation keeps it out too. */
  withIds: boolean;
  /** The wakalah wording the form shows (its label, from the server). Left out while it is not loaded; a submit needs it. */
  wakalahVersion?: string | undefined;
}

/** The father's Sayyid answer a child inherits (hanafi: lineage follows the father). */
export function fatherSayyidOf(f: IntakeForm): TriAnswer {
  if (f.familyType === 'two_parents' || f.familyType === 'single_father') return f.adults[0]?.sayyid ?? '';
  return f.fatherSayyid;
}

/** The Sayyid answer of another child's own father: an adult of the form, or the father described for this child or for one before. */
export function ownFatherSayyid(f: IntakeForm, c: PersonForm): TriAnswer {
  const parent = c.relation === 'stepchild' ? f.adults.find((a) => a.key === c.parentKey) : undefined;
  if (parent?.gender === 'male') return parent.sayyid;
  return (ownParents(f, c).father as { sayyid?: TriAnswer } | undefined)?.sayyid ?? '';
}

/** What the mother's own marital status says about the children's father, to start from. */
export const fatherStatusFrom = (marital: Marital): StatusForm['status'] => (marital === 'widowed' ? 'deceased' : marital === 'divorced' ? 'divorced' : marital === 'married' ? 'separated_elsewhere' : '');

export function wealthPayload(p: PersonForm, currency: string): Record<string, string> | undefined {
  if (p.hasWealth === 'no') return { currency, ...Object.fromEntries(WEALTH_FIELDS.map((k) => [k, '0'])) };
  if (p.hasWealth !== 'yes') return undefined;
  return { currency, ...Object.fromEntries(WEALTH_FIELDS.map((k) => [k, normalizeDigits(p.wealth[k].trim()) || '0'])) };
}

function memberPayload(f: IntakeForm, p: PersonForm, role: string, ctx: PayloadContext): Record<string, unknown> {
  const isChild = role === 'child' || role === 'other_child';
  const name = (n: NameForm) => { const parts = omitBlank(Object.fromEntries(ASKED_NAME_PARTS.map((k) => [k, n[k].trim()]))); return Object.keys(parts).length > 0 ? parts : undefined; };
  const id = ctx.withIds ? (p.noId ? '' : idState(p.idNumber) === 'valid' ? p.idNumber.trim() : idState(p.idNumber) === 'empty' ? '' : undefined) : undefined;
  return {
    ...omitBlank({
      key: p.key, nameArParts: name(p.nameArParts), nameEnParts: name(p.nameEnParts), dob: p.dob, gender: p.gender, noIdReason: p.noId ? p.noIdReason : '',
      phone: normalizeDigits(p.phone.trim()), maritalStatus: p.maritalStatus, muslim: p.muslim,
      sayyid: isChild ? fatherSayyidOf(f) : p.sayyid, roleInHousehold: role, relationToHead: p.relation, attachedTo: p.attachedTo,
    }),
    ...(id !== undefined ? { idNumber: id } : {}),
    // a blank monthly income or cash after Yes goes up blank (the server refuses it), never as 0
    ...(wealthPayload(p, ctx.currency) ? { wealth: { ...wealthPayload(p, ctx.currency), ...(p.hasWealth === 'yes' ? Object.fromEntries((['monthlyIncome', 'cash'] as const).filter((k) => !p.wealth[k].trim()).map((k) => [k, ''])) : {}) } } : {}),
    ...(!isChild && p.relation && p.ownUnit ? { ownUnit: true } : {}),
    ...(isChild && p.answers.childrenHere === 'yes' ? { hasChildrenWithThem: true } : {}),
  };
}

export const roleOf = (p: PersonForm, isChild: boolean, isApplicant: boolean): string =>
  isApplicant ? 'head' : isChild ? (p.kind === 'other' ? 'other_child' : 'child') : (RELATION_ROLE[p.relation] ?? 'other_adult');

function statusPayload(s: StatusForm) {
  return s.status ? { status: s.status, ...(s.explanation.trim() ? { explanation: s.explanation.trim() } : {}) } : undefined;
}

export function wakalahPayload(w: WakalahForm | undefined) {
  if (!w?.on) return undefined;
  const scopes = w.scopes;
  return {
    scopes,
    ...(scopes.includes('other') && w.otherProject.trim() ? { otherProject: w.otherProject.trim() } : {}),
    ...(w.consentMethod ? { consentMethod: w.consentMethod } : {}),
    ...(w.consentMethod === 'verbal_witness' && w.witnessName.trim() ? { witnessName: w.witnessName.trim() } : {}),
    ...(w.consentMethod === 'verbal_witness' && w.witnessName2.trim() ? { witnessName2: w.witnessName2.trim() } : {}),
    ...(w.validUntil ? { validUntil: w.validUntil } : {}),
  };
}

/** The intake API shape, built from the form. Blank optionals are left out so an unfinished draft stores cleanly. */
export function toPayload(f: IntakeForm, ctx: PayloadContext): Record<string, unknown> {
  const members = [
    ...f.adults.map((a, i) => ({ p: a, role: roleOf(a, false, i === 0) })),
    ...f.children.map((c) => ({ p: c, role: roleOf(c, true, false) })),
  ].map(({ p, role }) => memberPayload(f, p, role, ctx));
  const medical = ctx.includeMedical && f.answers.medicalNeed === 'yes' && Object.keys(f.medical).length > 0
    ? { persons: Object.entries(f.medical).map(([personKey, m]) => ({
        personKey, condition: m.condition.trim(), urgency: m.urgency,
        ...(ctx.country === 'GZ' ? {} : m.evacuated === 'yes' ? { evacuated: true, ...(m.evacuatedOn ? { evacuatedOn: m.evacuatedOn } : {}) } : m.evacuated === 'no' ? { evacuated: false } : {}),
        ...filled('answers', keptAnswers('medical', m.answers, m.answers)),
      })) }
    : undefined;
  const t = f.familyType;
  const caretaker = t === 'kin' || t === 'nonkin'
    ? omitBlank({
        related: t === 'kin', relationship: f.caretaker.relationship.trim(), fatherStatus: statusPayload(f.father), motherStatus: statusPayload(f.caretaker.mother),
        careSince: f.caretaker.careSince, expectedLength: f.caretaker.expectedLength, description: f.caretaker.description.trim(),
      })
    : undefined;
  const fatherDetails = t === 'single_mother' || t === 'single_father'
    ? omitBlank({ sayyid: f.fatherSayyid, status: statusPayload(f.father) })
    : undefined;
  const headKey = f.adults[0]?.key ?? '';
  const payload = omitBlank({
    familyType: t,
    units: [{ key: 'main', headKey, members }],
    address: omitBlank({ governorate: f.governorate.trim(), area: f.area.trim() }),
    housing: f.housing,
    children: f.children.map((c) => omitBlank({ personKey: c.key, schooling: c.schooling, ...ownParents(f, c) })),
    ...(fatherDetails ? { fatherDetails } : {}),
    ...(caretaker ? { caretaker } : {}),
    ...(medical ? { medical } : {}),
    ...(f.caseWorkerNotes.trim() ? { caseWorkerNotes: f.caseWorkerNotes.trim() } : {}),
    preferredLanguage: f.preferredLanguage,
    consent: {
      privacyNoticeVersion: STAFF_INTAKE_PRIVACY_VERSION,
      ...(ctx.wakalahVersion ? { wakalahWordingVersion: ctx.wakalahVersion } : {}),
      wakalahAcknowledged: f.wakalahAck,
      privacyAcknowledged: f.privacyAck,
      perPerson: allPeople(f).map((p) => {
        const wakalah = wakalahPayload(f.wakalah[p.key]);
        // a box only counts for a person with a phone: the consent is recorded on that number
        const box = p.phone.trim() && f.agreed.includes(p.key) ? f.messaging[p.key] : undefined;
        const messaging = box && (box.whatsapp || box.sms) ? { whatsapp: box.whatsapp, sms: box.sms, wordingVersion: STAFF_INTAKE_WHATSAPP_WORDING.version } : undefined;
        return { personKey: p.key, agreed: f.agreed.includes(p.key), ...(wakalah ? { wakalah } : {}), ...(messaging ? { messaging } : {}) };
      }),
    },
  });
  return { ...payload, ...listPayload(f, payload, ctx) };
}

const filled = <V extends object>(key: string, v: V): Record<string, V> => (Object.keys(v).length > 0 ? { [key]: v } : {});

/** The own parents of another child: on the form, or the father as described (or the one described before). */
function ownParents(f: IntakeForm, c: PersonForm): Record<string, unknown> {
  if (c.kind !== 'other') return {};
  const step = c.relation === 'stepchild';
  const parent = step ? f.adults.find((a) => a.key === c.parentKey) : undefined;
  if (step && !c.parentKey) return {};
  if (parent?.gender === 'male') return { parentKey: parent.key };
  const same = c.father.sameAs;
  const src = same === 'family' ? { sayyid: f.fatherSayyid, status: f.father } : (f.children.find((x) => x.key === same)?.father ?? c.father);
  return { ...(parent ? { parentKey: parent.key } : {}), father: omitBlank({ sayyid: src.sayyid, status: statusPayload(src.status) }), ...(same ? { sameFatherAs: same } : {}) };
}

/** What the questions of the list depend on, from a payload; `answers` are the raw ones, so a change shows its follow-up question at once. */
export function factsOf(f: IntakeForm, ctx: PayloadContext): { family: IntakeFacts; person: (key: string) => IntakeFacts } {
  return facts(f, toPayload(f, ctx), ctx);
}
function facts(f: IntakeForm, payload: Record<string, unknown>, { country, gazaArrival }: Pick<PayloadContext, 'country' | 'gazaArrival'>): { family: IntakeFacts; person: (key: string) => IntakeFacts } {
  const v = { ...payload, answers: { family: f.answers, people: Object.fromEntries(allPeople(f).map((p) => [p.key, p.answers])), aid: [] } } as unknown as IntakeInput;
  const members = v.units.flatMap((u) => u.members);
  return {
    family: intakeFamilyFacts(v, country),
    person: (key) => { const m = members.find((x) => x.key === key); return m ? intakePersonFacts(v, { ...m, dob: m.dob ?? '' }, country, undefined, gazaArrival) : {}; },
  };
}

/** The answers and documents of the question list: only what is asked. */
function listPayload(f: IntakeForm, payload: Record<string, unknown>, ctx: PayloadContext): Record<string, unknown> {
  const at = facts(f, payload, ctx);
  const people = allPeople(f);
  const documents = people.flatMap((p, i) => {
    const person = at.person(p.key);
    return Object.entries(p.docs).flatMap(([question, d]) => {
      const q = INTAKE_QUESTION.get(question);
      const asked = q && (q.scope === 'family' ? i === 0 && isAsked(q, at.family) : isAsked(q, person));
      return !asked || !d.state ? [] : [{ personKey: p.key, question, state: d.state, ...(d.state === 'missing' && d.reason ? { reason: d.reason } : {}) }];
    });
  });
  return {
    answers: {
      family: keptAnswers('family', at.family, f.answers),
      people: Object.fromEntries(people.map((p) => [p.key, keptAnswers('person', at.person(p.key), p.answers)] as const).filter(([, a]) => Object.keys(a).length > 0)),
      aid: f.answers.aidReceived === 'yes' ? f.aid.map((a) => ({ ...keptAnswers('aid', a, a), ...(a.givenTo ? { givenTo: a.givenTo } : {}) })) : [],
    },
    documents,
  };
}

/** Units the form will create, from the same planner the server runs (parsed input is not needed for a preview). */
export function planUnits(f: IntakeForm, currency: string, country: string): PlannedUnit[] {
  if (!f.familyType || f.adults.length === 0) return [];
  const payload = toPayload(f, { currency, country, includeMedical: false, withIds: false });
  try {
    return splitFamilyUnits(payload as unknown as IntakeInput);
  } catch {
    return [];
  }
}

/** Whether every person's consent is ticked, and both acknowledgements. */
export const everyoneAgreed = (f: IntakeForm): boolean => allPeople(f).every((p) => f.agreed.includes(p.key));
export const consentComplete = (f: IntakeForm): boolean => everyoneAgreed(f) && f.privacyAck && f.wakalahAck;

/** An edit of the whole form: a patch, or a function of the latest form (so quick successive edits never use a stale copy). */
export type FormPatch = Partial<IntakeForm> | ((f: IntakeForm) => Partial<IntakeForm>);
