import {
  fullName,
  isValidIdNumber,
  NAME_PARTS,
  normalizeDigits,
  splitFamilyUnits,
  STAFF_INTAKE_PRIVACY_VERSION,
  STAFF_INTAKE_WHATSAPP_WORDING,
  type ConsentMethod,
  type FamilyType,
  type IntakeInput,
  type NamePart,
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

/** A name as typed, in its four parts. */
export type NameForm = Record<NamePart, string>;
const emptyName = (): NameForm => ({ first: '', father: '', grandfather: '', family: '' });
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
  /** Adults: relation to the applicant ('' for the applicant). */
  relation: string;
  /** Children: the child is the family's own child, or another child in the home. */
  kind: 'own' | 'other';
  schooling: '' | 'in_school' | 'not_in_school' | 'too_young' | 'university';
  ownUnit: boolean;
  /** The user toggled ownUnit themselves: the default is no longer recomputed. */
  ownUnitSet: boolean;
  hasChildrenWithThem: boolean;
  attachedTo: string;
}

export interface StatusForm {
  status: '' | ParentStatus;
  explanation: string;
}
/** One person's medical answers. `evacuated` is '' until answered; the date exists only for Yes. */
export interface MedicalForm { condition: string; urgency: string; evacuated?: '' | 'yes' | 'no'; evacuatedOn?: string }
export const newMedical = (): MedicalForm => ({ condition: '', urgency: 'routine', evacuated: '', evacuatedOn: '' });

export interface IntakeForm {
  familyType: '' | FamilyType;
  adults: PersonForm[];
  children: PersonForm[];
  governorate: string;
  area: string;
  details: string;
  housing: string;
  /** Asked of a displaced family only; not required. */
  wouldRent: '' | 'yes' | 'no';
  fatherSayyid: TriAnswer;
  father: StatusForm;
  caretaker: { relationship: string; mother: StatusForm; careSince: string; expectedLength: '' | 'temporary' | 'long_term'; description: string };
  /** personKey -> medical answers; a key present means the person needs medical support. */
  medical: Record<string, MedicalForm>;
  caseWorkerNotes: string;
  missing: Array<{ personKey: string; documentTypeId: string; reason: string }>;
  preferredLanguage: 'ar' | 'en';
  privacyAck: boolean;
  wakalahAck: boolean;
  /** Keys of people whose consent was unticked (everyone else agrees by default). */
  unticked: string[];
  wakalah: Record<string, WakalahForm>;
  /** personKey -> the messaging boxes ticked for that person (staff confirm the person agreed; nothing ticked records nothing). */
  messaging: Record<string, { whatsapp: boolean; sms: boolean }>;
}

let counter = 0;
export const newKey = (prefix: string): string => `${prefix}${(counter += 1)}-${Math.random().toString(36).slice(2, 6)}`;

export function newPerson(prefix: string, over: Partial<PersonForm> = {}): PersonForm {
  return {
    key: newKey(prefix), nameArParts: emptyName(), nameEnParts: emptyName(), dob: '', gender: '', idNumber: '', noId: false, noIdReason: '', phone: '', maritalStatus: '', muslim: '', sayyid: '',
    hasWealth: '', wealth: emptyWealth(), relation: '', kind: 'own', schooling: '', ownUnit: false, ownUnitSet: false, hasChildrenWithThem: false, attachedTo: '', ...over,
  };
}

export function initialForm(): IntakeForm {
  return {
    familyType: '', adults: [newPerson('a')], children: [], governorate: '', area: '', details: '', housing: '', wouldRent: '', fatherSayyid: '',
    father: { status: '', explanation: '' },
    caretaker: { relationship: '', mother: { status: '', explanation: '' }, careSince: '', expectedLength: '', description: '' },
    medical: {}, caseWorkerNotes: '', missing: [], preferredLanguage: 'ar', privacyAck: false, wakalahAck: false, unticked: [], wakalah: {}, messaging: {},
  };
}

export const ADULT_RELATIONS = ['wife', 'co_wife', 'father', 'mother', 'brother', 'sister', 'father_in_law', 'mother_in_law', 'other_male_relative', 'other_female_relative'] as const;
const RELATION_GENDER: Record<string, 'male' | 'female'> = {
  husband: 'male', wife: 'female', co_wife: 'female', father: 'male', mother: 'female', brother: 'male', sister: 'female',
  father_in_law: 'male', mother_in_law: 'female', other_male_relative: 'male', other_female_relative: 'female',
};
export const relationGender = (relation: string): 'male' | 'female' | undefined => RELATION_GENDER[relation];
const RELATION_ROLE: Record<string, 'spouse' | 'parent' | 'sibling' | 'other_adult'> = {
  husband: 'spouse', wife: 'spouse', co_wife: 'other_adult', father: 'parent', mother: 'parent', brother: 'sibling', sister: 'sibling',
};
const SPLITTING_RELATIONS = ['father', 'mother', 'father_in_law', 'mother_in_law'];
/** Parents and in-laws of a two-parent family default to their own unit, because the server only splits them when marked. */
export const defaultOwnUnit = (familyType: string, relation: string): boolean => familyType === 'two_parents' && SPLITTING_RELATIONS.includes(relation);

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
  return { ...form, familyType, adults: [applicant, ...adults], children };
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

export function wealthPayload(p: PersonForm, currency: string): Record<string, string> | undefined {
  if (p.hasWealth === 'no') return { currency, ...Object.fromEntries(WEALTH_FIELDS.map((k) => [k, '0'])) };
  if (p.hasWealth !== 'yes') return undefined;
  return { currency, ...Object.fromEntries(WEALTH_FIELDS.map((k) => [k, normalizeDigits(p.wealth[k].trim()) || '0'])) };
}

function memberPayload(f: IntakeForm, p: PersonForm, role: string, ctx: PayloadContext): Record<string, unknown> {
  const isChild = role === 'child' || role === 'other_child';
  const name = (n: NameForm) => omitBlank(Object.fromEntries(NAME_PARTS.map((k) => [k, n[k].trim()])));
  const id = ctx.withIds ? (p.noId ? '' : idState(p.idNumber) === 'valid' ? p.idNumber.trim() : idState(p.idNumber) === 'empty' ? '' : undefined) : undefined;
  return {
    ...omitBlank({
      key: p.key, nameArParts: name(p.nameArParts), nameEnParts: name(p.nameEnParts), dob: p.dob, gender: p.gender, noIdReason: p.noId ? p.noIdReason : '',
      phone: normalizeDigits(p.phone.trim()), maritalStatus: p.maritalStatus, muslim: p.muslim,
      sayyid: isChild ? fatherSayyidOf(f) : p.sayyid, roleInHousehold: role, relationToHead: p.relation, attachedTo: p.attachedTo,
    }),
    ...(id !== undefined ? { idNumber: id } : {}),
    // a blank monthly income after Yes goes up blank (the server refuses it), never as 0
    ...(wealthPayload(p, ctx.currency) ? { wealth: { ...wealthPayload(p, ctx.currency), ...(p.hasWealth === 'yes' && !p.wealth.monthlyIncome.trim() ? { monthlyIncome: '' } : {}) } } : {}),
    ...(!isChild && p.relation && p.ownUnit ? { ownUnit: true } : {}),
    ...(isChild && p.hasChildrenWithThem ? { hasChildrenWithThem: true } : {}),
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
  const medical = ctx.includeMedical && Object.keys(f.medical).length > 0
    ? { persons: Object.entries(f.medical).map(([personKey, m]) => ({
        personKey, condition: m.condition.trim(), urgency: m.urgency,
        ...(m.evacuated === 'yes' ? { evacuated: true, ...(m.evacuatedOn ? { evacuatedOn: m.evacuatedOn } : {}) } : m.evacuated === 'no' ? { evacuated: false } : {}),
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
  return omitBlank({
    familyType: t,
    units: [{ key: 'main', headKey, members }],
    address: omitBlank({ governorate: f.governorate.trim(), area: f.area.trim(), details: f.details.trim() }),
    housing: f.housing,
    ...(f.housing === 'displaced' && f.wouldRent ? { wouldRent: f.wouldRent === 'yes' } : {}),
    children: f.children.map((c) => omitBlank({ personKey: c.key, schooling: c.schooling })),
    ...(fatherDetails ? { fatherDetails } : {}),
    ...(caretaker ? { caretaker } : {}),
    ...(medical ? { medical } : {}),
    ...(f.caseWorkerNotes.trim() ? { caseWorkerNotes: f.caseWorkerNotes.trim() } : {}),
    missingDocuments: f.missing.filter((m) => m.documentTypeId && m.reason),
    preferredLanguage: f.preferredLanguage,
    consent: {
      privacyNoticeVersion: STAFF_INTAKE_PRIVACY_VERSION,
      ...(ctx.wakalahVersion ? { wakalahWordingVersion: ctx.wakalahVersion } : {}),
      wakalahAcknowledged: f.wakalahAck,
      privacyAcknowledged: f.privacyAck,
      perPerson: allPeople(f).map((p) => {
        const wakalah = wakalahPayload(f.wakalah[p.key]);
        // a box only counts for a person with a phone: the consent is recorded on that number
        const box = p.phone.trim() && !f.unticked.includes(p.key) ? f.messaging[p.key] : undefined;
        const messaging = box && (box.whatsapp || box.sms) ? { whatsapp: box.whatsapp, sms: box.sms, wordingVersion: STAFF_INTAKE_WHATSAPP_WORDING.version } : undefined;
        return { personKey: p.key, agreed: !f.unticked.includes(p.key), ...(wakalah ? { wakalah } : {}), ...(messaging ? { messaging } : {}) };
      }),
    },
  });
}

/** Units the form will create, from the same planner the server runs (parsed input is not needed for a preview). */
export function planUnits(f: IntakeForm, currency: string): PlannedUnit[] {
  if (!f.familyType || f.adults.length === 0) return [];
  const payload = toPayload(f, { currency, includeMedical: false, withIds: false });
  try {
    return splitFamilyUnits(payload as unknown as IntakeInput);
  } catch {
    return [];
  }
}

/** Whether every person's consent is ticked, and both acknowledgements. */
export const consentComplete = (f: IntakeForm): boolean => f.unticked.length === 0 && f.privacyAck && f.wakalahAck;

/** An edit of the whole form: a patch, or a function of the latest form (so quick successive edits never use a stale copy). */
export type FormPatch = Partial<IntakeForm> | ((f: IntakeForm) => Partial<IntakeForm>);
