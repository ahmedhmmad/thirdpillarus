import { z } from 'zod';
import { CURRENCY_CODES } from '../currencies';
import { normalizeDigits } from '../digits';
import { Money } from '../money';
import { normalizePhone } from '../phone';
import { uuidSchema } from './common';
import { resolveForm, type ResolvedQuestion } from '../forms/catalog';
import { checkAnswers, MAX_AID_ENTRIES, MAX_ANSWER } from '../forms/intake-answers';

export const FAMILY_TYPES = ['two_parents', 'single_mother', 'single_father', 'kin', 'nonkin', 'no_children', 'elderly'] as const;
export const HOUSEHOLD_STATUSES = ['draft', 'pending_review', 'active', 'active_imported', 'waiting_list', 'denied', 'inactive'] as const;
export const ROLE_IN_HOUSEHOLD = ['head', 'spouse', 'child', 'other_child', 'parent', 'sibling', 'other_adult'] as const;
export const TRI = ['yes', 'no', 'unsure'] as const;
/** The housing a form offers. Where a country does not offer "displaced", a form that already says so still shows it. */
export const housingOffered = (displaced: boolean, chosen?: string): typeof HOUSING[number][] => HOUSING.filter((h) => h !== 'displaced' || displaced || chosen === h);
export const HOUSING = ['renting', 'sharing', 'homeless', 'hospital', 'owned', 'damaged', 'displaced', 'other'] as const;
export const SCHOOLING = ['in_school', 'not_in_school', 'too_young', 'university'] as const;
export const PARENT_STATUS = ['deceased', 'missing', 'detention', 'separated_here', 'separated_elsewhere', 'divorced', 'unable', 'remarried', 'abandoned', 'unknown', 'other'] as const;
export const WAKALAH_SCOPES = ['orphan', 'rent', 'school', 'other'] as const;
export const CONSENT_METHODS = ['signature', 'thumbprint', 'verbal_witness'] as const;
export const DOC_MISSING_REASONS = ['lost', 'elsewhere', 'being_issued', 'never_had', 'other'] as const;

export type FamilyType = (typeof FAMILY_TYPES)[number];
export type HouseholdStatus = (typeof HOUSEHOLD_STATUSES)[number];
export type RoleInHousehold = (typeof ROLE_IN_HOUSEHOLD)[number];
export type Tri = (typeof TRI)[number];
export type DocMissingReason = (typeof DOC_MISSING_REASONS)[number];
export type ParentStatus = (typeof PARENT_STATUS)[number];
export type WakalahScope = (typeof WAKALAH_SCOPES)[number];
export type ConsentMethod = (typeof CONSENT_METHODS)[number];

export const TriSchema = z.enum(TRI);

/**
 * The optional messaging boxes of one person at staff intake (design 5.5): all unticked unless the family agreed. An unticked box
 * records nothing (it is not a withdrawal). `email` only counts when the person has an email contact point.
 */
export const IntakeMessagingConsentSchema = z.object({
  whatsapp: z.boolean().default(false),
  sms: z.boolean().default(false),
  email: z.boolean().default(false),
  /** Which wording the family was shown; needed when any box is ticked. */
  wordingVersion: z.string().trim().min(1).max(50).optional(),
}).refine((m) => !(m.whatsapp || m.sms || m.email) || !!m.wordingVersion, { message: 'wordingVersion is required when a messaging box is ticked', path: ['wordingVersion'] });
export type IntakeMessagingConsent = z.output<typeof IntakeMessagingConsentSchema>;

const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'expected YYYY-MM-DD')
  .refine((s) => {
    const d = new Date(`${s}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
  }, 'not a calendar date');
export const IsoDateSchema = isoDate;

/** The scope and consent terms of one wakalah (Task 10). Shared by the intake form and POST /persons/:id/wakalah. */
export const WakalahBaseSchema = z.object({
  scopes: z.array(z.enum(WAKALAH_SCOPES)).min(1).refine((a) => new Set(a).size === a.length, 'scopes must not repeat'),
  /** Required when `other` is one of the scopes. */
  otherProject: z.string().trim().min(1).max(300).optional(),
  consentMethod: z.enum(CONSENT_METHODS),
  /** verbal_witness needs two witness names. */
  witnessName: z.string().trim().min(1).max(200).optional(),
  witnessName2: z.string().trim().min(1).max(200).optional(),
  /** Last day the wakalah is valid; omitted = until revoked. */
  validUntil: isoDate.optional(),
});
export function refineWakalahTerms(v: z.output<typeof WakalahBaseSchema>, ctx: z.RefinementCtx): void {
  const bad = (path: (string | number)[], message: string) => ctx.addIssue({ code: 'custom', path, message });
  if (v.scopes.includes('other') && !v.otherProject) bad(['otherProject'], 'otherProject is required when the scope other is chosen');
  if (v.consentMethod === 'verbal_witness') {
    if (!v.witnessName) bad(['witnessName'], 'verbal consent needs two witness names');
    if (!v.witnessName2) bad(['witnessName2'], 'verbal consent needs two witness names');
  }
}
/** Today (or `asOf`) as YYYY-MM-DD in UTC; the day a wakalah without a validFrom starts. */
export const todayUtc = (asOf: Date = new Date()): string => asOf.toISOString().slice(0, 10);
/** Intake terms start on the day of `asOf` (default today), so an end date before it could never be in force. */
export const makeWakalahTermsSchema = (asOf?: Date) => WakalahBaseSchema.superRefine(refineWakalahTerms).superRefine((v, ctx) => {
  if (v.validUntil && v.validUntil < todayUtc(asOf)) ctx.addIssue({ code: 'custom', path: ['validUntil'], message: 'validUntil is in the past' });
});
export const WakalahTermsSchema = makeWakalahTermsSchema();
export type WakalahTerms = z.output<typeof WakalahTermsSchema>;

/**
 * An ID number as the server canonicalizes it before sealing: Arabic-Indic digits to Latin, separators dropped, letters uppercased.
 * Valid when 5 to 32 characters of [0-9A-Z] remain (passports included).
 */
export const canonicalId = (plain: string): string => normalizeDigits(plain).replace(/[^0-9A-Za-z]/g, '').toUpperCase();
export const ID_NUMBER_RE = /^[0-9A-Z]{5,32}$/;
export const isValidIdNumber = (plain: string): boolean => ID_NUMBER_RE.test(canonicalId(plain));

const nameText = z.string().trim().min(1).max(200);

/** The parts of a name, in the order it is written. */
export const NAME_PARTS = ['first', 'father', 'grandfather', 'family'] as const;
export type NamePart = (typeof NAME_PARTS)[number];
/** The parts the forms ask for, and the ones that may not be left out. */
export const ASKED_NAME_PARTS = ['first', 'father', 'family'] as const;
export type AskedNamePart = (typeof ASKED_NAME_PARTS)[number];
export const REQUIRED_NAME_PARTS: readonly NamePart[] = ['first', 'family'];
export const MAX_NAME_PART = 60;
const namePart = z.string().trim().min(1).max(MAX_NAME_PART);
/** The forms ask for the first name, the father's name and the family name; only the father's may be left out. An older form also sent the grandfather's. */
export const NamePartsSchema = z.object({ first: namePart, father: namePart.optional(), grandfather: namePart.optional(), family: namePart });
export type NameParts = z.output<typeof NamePartsSchema>;
/** The full name, as every list, card and message shows it. */
export const fullName = (p: { [K in NamePart]?: string | undefined }): string => NAME_PARTS.map((k) => p[k]?.trim() ?? '').filter(Boolean).join(' ');

/** Money amount as ASCII decimal text, >= 0; Arabic-Indic digits accepted. */
const nonNegativeAmount = z.preprocess(
  (v) => (typeof v === 'string' ? normalizeDigits(v.trim()) : v),
  z.string().superRefine((s, ctx) => {
    if (!/^\d+(\.\d+)?$/.test(s)) ctx.addIssue({ code: 'custom', message: 'expected a non-negative decimal amount' });
  }),
);

/** Asked only when the person has income or assets (the wealth object is sent only then): a blank is refused, never stored as 0. */
export const MONTHLY_INCOME_REQUIRED = 'monthly income is required when the person has income or assets';
export const CASH_REQUIRED = 'cash on hand and in bank is required when the person has income or assets';
const askedAmount = (blank: string) => z.preprocess(
  (v) => (typeof v === 'string' ? normalizeDigits(v.trim()) : v),
  z.string().superRefine((s, ctx) => {
    if (s === '') ctx.addIssue({ code: 'custom', message: blank });
    else if (!/^\d+(\.\d+)?$/.test(s)) ctx.addIssue({ code: 'custom', message: 'expected a non-negative decimal amount' });
  }),
);

export const WealthAnswersSchema = z
  .object({
    currency: z.enum(CURRENCY_CODES),
    monthlyIncome: askedAmount(MONTHLY_INCOME_REQUIRED),
    cash: askedAmount(CASH_REQUIRED),
    gold: nonNegativeAmount,
    silver: nonNegativeAmount,
    otherAssets: nonNegativeAmount,
    owedToThem: nonNegativeAmount,
    debts: nonNegativeAmount,
  })
  .strict()
  .superRefine((v, ctx) => {
    for (const k of ['monthlyIncome', 'cash', 'gold', 'silver', 'otherAssets', 'owedToThem', 'debts'] as const) {
      if (v[k] === '') continue; // already refused above (a blank income or cash)
      try {
        Money.parse(v[k], v.currency);
      } catch (e) {
        ctx.addIssue({ code: 'custom', path: [k], message: (e as Error).message });
      }
    }
  });
export type WealthAnswers = z.output<typeof WealthAnswersSchema>;

/** `countryPhoneCode` (e.g. "+970") lets a national-format number such as "0599 123 456" normalize to E.164. */
export function makePersonInputSchema(countryPhoneCode?: string) {
  return z
    .object({
      /** The full names are built from the parts; an intake needs the parts (refineIntake). */
      nameArParts: NamePartsSchema.optional(),
      nameEnParts: NamePartsSchema.optional(),
      nameAr: nameText.optional(),
      nameEn: nameText.optional(),
      dob: isoDate,
      gender: z.enum(['male', 'female']),
      idNumber: z
        .preprocess((v) => (typeof v === 'string' ? canonicalId(v) || undefined : v), z.string().regex(ID_NUMBER_RE, 'invalid id number').optional())
        .optional(),
      /** Why the person has no ID number. An ID number given as well wins. */
      noIdReason: z.enum(DOC_MISSING_REASONS).optional(),
      // '' means absent (an empty form field).
      phone: z
        .preprocess(
          (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
          z
            .string()
            .trim()
            .transform((raw, ctx) => {
              const p = normalizePhone(raw, countryPhoneCode);
              if (!p) ctx.addIssue({ code: 'custom', message: 'invalid phone number' });
              return p ?? z.NEVER;
            })
            .optional(),
        )
        .optional(),
      maritalStatus: z.enum(['single', 'married', 'divorced', 'widowed']).optional(),
      muslim: TriSchema,
      sayyid: TriSchema,
      wealth: WealthAnswersSchema.optional(),
      roleInHousehold: z.enum(ROLE_IN_HOUSEHOLD),
      /** husband, wife, co_wife, father, mother, brother, sister, father_in_law, mother_in_law, other_male_relative, other_female_relative, ... */
      relationToHead: z.string().trim().min(1).max(100).optional(),
      /** A relative adult (or the parents or in-laws) who should get their own family unit. */
      ownUnit: z.boolean().optional(),
      /** Key of the person whose family unit this person belongs to (a married child's spouse or child). */
      attachedTo: z.string().trim().min(1).max(64).optional(),
      /** A divorced or widowed child aged 15+ with children living with them. */
      hasChildrenWithThem: z.boolean().optional(),
    })
    .superRefine((v, ctx) => {
      if (!v.nameAr && !v.nameEn && !v.nameArParts && !v.nameEnParts) ctx.addIssue({ code: 'custom', path: ['nameArParts'], message: 'required' });
    })
    .transform((v) => ({
      ...v,
      ...(v.nameArParts ? { nameAr: fullName(v.nameArParts) } : {}),
      ...(v.nameEnParts ? { nameEn: fullName(v.nameEnParts) } : {}),
    }));
}
export const PersonInputSchema = makePersonInputSchema();
export type PersonInput = z.output<typeof PersonInputSchema>;

const keySchema = z.string().trim().min(1).max(64);
export const EVACUATION_DATE_REQUIRED = 'the evacuation date is required when the person was evacuated';
export const EVACUATION_DATE_NOT_EVACUATED = 'the evacuation date is only for a person who was evacuated';
export const EVACUATION_DATE_FUTURE = 'the evacuation date cannot be in the future';
/** The one evacuation rule, used by intake and by the profile's evacuation edit. `asOf`: the day the answer was given, default today. */
export function checkEvacuation(m: { evacuated?: boolean | undefined; evacuatedOn?: string | undefined }, at: (string | number)[], bad: (path: (string | number)[], message: string) => void, asOf?: Date): void {
  if (m.evacuated === undefined) bad([...at, 'evacuated'], 'required');
  else if (m.evacuated && !m.evacuatedOn) bad([...at, 'evacuatedOn'], EVACUATION_DATE_REQUIRED);
  else if (!m.evacuated && m.evacuatedOn) bad([...at, 'evacuatedOn'], EVACUATION_DATE_NOT_EVACUATED);
  else if (m.evacuatedOn && m.evacuatedOn > todayUtc(asOf)) bad([...at, 'evacuatedOn'], EVACUATION_DATE_FUTURE);
}
export const INTAKE_MEDICAL_URGENCY = ['routine', 'urgent', 'critical'] as const;

const answersSchema = z.record(z.string().max(64), z.union([z.string().max(MAX_ANSWER), z.array(z.string().max(64)).max(20)]));
/** The answers to the question list (forms/intake-questions.ts), by question id. What each needs is checked by checkAnswers. */
export const IntakeAnswersSchema = z.object({
  family: answersSchema.default({}),
  people: z.record(keySchema, answersSchema).default({}),
  aid: z.array(answersSchema).max(MAX_AID_ENTRIES).default([]),
});
/** A document of the list: attached (sent after the registration is accepted), or not there now and why. */
export const DocumentAnswerSchema = z.object({
  personKey: keySchema, question: z.string().min(1).max(64), state: z.enum(['file', 'missing']), reason: z.enum(DOC_MISSING_REASONS).optional(),
});

export function makeFamilyUnitInputSchema(countryPhoneCode?: string) {
  const person = makePersonInputSchema(countryPhoneCode);
  // PersonInput is a ZodEffects, so merge the key in through an intersection of outputs.
  const member = z.intersection(person, z.object({ key: keySchema }));
  return z.object({ key: keySchema, headKey: keySchema, members: z.array(member).min(1) });
}
export const FamilyUnitInputSchema = makeFamilyUnitInputSchema();
export type FamilyUnitInput = z.output<typeof FamilyUnitInputSchema>;

export const AddressSchema = z.object({
  governorate: z.string().trim().min(1).max(200).optional(),
  area: z.string().trim().min(1).max(200).optional(),
  details: z.string().trim().max(500).optional(),
});

export const ParentStatusSchema = z.object({
  status: z.enum(PARENT_STATUS),
  explanation: z.string().trim().max(1000).optional(),
});

/** `asOf`: the day the family signed (a registration sent later from a phone), default today. */
export function makeIntakeInputSchema(countryPhoneCode?: string, asOf?: Date) {
  return z.object({
    familyType: z.enum(FAMILY_TYPES),
    units: z.array(makeFamilyUnitInputSchema(countryPhoneCode)).min(1),
    address: AddressSchema,
    housing: z.enum(HOUSING),
    /** Asked of a displaced family only: would it rent a home if helped with the rent? Left out: not asked. */
    children: z
      .array(z.object({
        personKey: keySchema,
        schooling: z.enum(SCHOOLING).optional(),
        /** The adult of the form who is this child's own father or mother, for a child who is not the couple's (a stepchild). */
        parentKey: keySchema.optional(),
        /** The child's own father when he is not on the form. Without his Sayyid answer the child needs a review. */
        father: z.object({ sayyid: TriSchema.optional(), status: ParentStatusSchema.optional() }).optional(),
        /** The father is the one already given: for another child (their key), or for the children of the family ('family'). `father` repeats his answers. */
        sameFatherAs: keySchema.optional(),
      }))
      .default([]),
    fatherDetails: z.object({ sayyid: TriSchema.optional(), status: ParentStatusSchema.optional() }).optional(),
    caretaker: z
      .object({
        related: z.boolean(),
        relationship: z.string().trim().max(100).optional(),
        fatherStatus: ParentStatusSchema.optional(),
        motherStatus: ParentStatusSchema.optional(),
        careSince: isoDate.optional(),
        expectedLength: z.enum(['temporary', 'long_term']).optional(),
        description: z.string().trim().max(2000).optional(),
      })
      .optional(),
    /** Medical needs (RF4): only a submitter holding `medical` may send them; written to medical_needs, never kept in the payload. */
    medical: z
      .object({
        persons: z.array(z.object({
          personKey: keySchema, condition: z.string().trim().max(500), urgency: z.enum(INTAKE_MEDICAL_URGENCY),
          /** Medically evacuated (staff intake asks it; refineIntake refuses a submit without it). The date is required when Yes and refused when No. */
          evacuated: z.boolean().optional(),
          evacuatedOn: isoDate.optional(),
          answers: answersSchema.optional(),
        })),
      })
      .optional(),
    answers: IntakeAnswersSchema.default({}),
    documents: z.array(DocumentAnswerSchema).max(400).default([]),
    caseWorkerNotes: z.string().trim().max(5000).optional(),
    /** Required documents the family cannot supply now (general document types only). Opens a missing_documents review item. */
    missingDocuments: z
      .array(z.object({ personKey: keySchema, documentTypeId: uuidSchema, reason: z.enum(DOC_MISSING_REASONS) }))
      .default([]),
    preferredLanguage: z.enum(['ar', 'en']).default('ar'),
    consent: z.object({
      privacyNoticeVersion: z.string().trim().min(1).max(50),
      wakalahWordingVersion: z.string().trim().min(1).max(50),
      /** The wakalah text and the privacy notice were both read and accepted (mockup section 8). */
      wakalahAcknowledged: z.boolean(),
      /** Set only by the public application: it asks no wakalah online, staff record it later. A staff draft never carries it (IntakeService drops it). */
      wakalahDeferred: z.boolean().optional(),
      privacyAcknowledged: z.boolean(),
      perPerson: z.array(
        z.object({
          personKey: keySchema,
          agreed: z.boolean(),
          /** The wakalah this person gave (a minor's is signed by the unit head). Omitted = none recorded. */
          wakalah: makeWakalahTermsSchema(asOf).optional(),
          /** Messaging consent boxes (Phase 4b). Omitted = all unticked. */
          messaging: IntakeMessagingConsentSchema.default({ whatsapp: false, sms: false, email: false }),
        }),
      ),
    }),
  });
}
export const IntakeInputSchema = makeIntakeInputSchema();
export type IntakeInput = z.output<typeof IntakeInputSchema>;

const CHILD_ROLES: readonly string[] = ['child', 'other_child'];

export const CHILD_NOT_YOUNGER = 'a child of the family must be younger than the parents';
/** null: an imported family, whose type is not known. */
const PARENT_FAMILIES: readonly (string | null)[] = ['two_parents', 'single_mother', 'single_father', null];
/**
 * The places in `members` of each child of the family born on or before the day the head was born, or before every wife's. A child of an
 * earlier marriage may be older than one wife, not than all. "Another child living with the family" and caretaker families are left out.
 * Used by intake, by the import and by the profile.
 */
export function childrenNotYounger(
  familyType: string | null, members: ReadonlyArray<{ roleInHousehold: string; dob: string | null; relationToHead?: string | null | undefined }>, opts: { headOnly?: boolean | undefined } = {},
): number[] {
  if (!PARENT_FAMILIES.includes(familyType)) return [];
  const head = members.find((m) => m.roleInHousehold === 'head')?.dob;
  const wives = opts.headOnly ? [] : members.flatMap((m) => ((m.roleInHousehold === 'spouse' || m.relationToHead === 'co_wife') && m.dob ? [m.dob] : []));
  return members.flatMap((m, i) => {
    const dob = m.dob;
    if (m.roleInHousehold !== 'child' || !dob) return [];
    return (head && dob <= head) || (wives.length > 0 && wives.every((w) => dob <= w)) ? [i] : [];
  });
}

/**
 * Cross-field checks for an intake form (use with `.superRefine(refineIntake)` or makeValidatedIntakeSchema).
 * A person who exists but has `agreed: false` is NOT an issue here: the API answers that with 422 consent_missing.
 */
export function refineIntake(v: IntakeInput, ctx: z.RefinementCtx, opts: { areaOptional?: boolean; asOf?: Date | undefined; sealedIdKeys?: ReadonlySet<string> | undefined; country?: string | undefined } = {}): void {
  const bad = (path: (string | number)[], message: string) => ctx.addIssue({ code: 'custom', path, message });
  const members = v.units.flatMap((u) => u.members);
  const keys = new Set<string>();
  const unitKeys = new Set<string>();
  v.units.forEach((u, ui) => {
    if (unitKeys.has(u.key)) bad(['units', ui, 'key'], 'duplicate unit key');
    unitKeys.add(u.key);
    u.members.forEach((m, mi) => {
      if (keys.has(m.key)) bad(['units', ui, 'members', mi, 'key'], 'duplicate member key');
      keys.add(m.key);
    });
    if (!u.members.some((m) => m.key === u.headKey)) bad(['units', ui, 'headKey'], 'headKey must be one of the unit members');
  });
  members.forEach((m) => {
    if (m.attachedTo && (m.attachedTo === m.key || !keys.has(m.attachedTo))) {
      bad(['units'], `attachedTo of ${m.key} must be another member of the form`);
    }
  });
  const attached = new Map(members.flatMap((m) => (m.attachedTo ? [[m.key, m.attachedTo] as const] : [])));
  for (const start of attached.keys()) {
    const trail = new Set<string>([start]);
    for (let k = attached.get(start); k !== undefined; k = attached.get(k)) {
      if (trail.has(k)) {
        bad(['units'], `attachedTo cycle at ${start}`);
        break;
      }
      trail.add(k);
    }
  }
  v.missingDocuments.forEach((d, i) => {
    if (!keys.has(d.personKey)) bad(['missingDocuments', i, 'personKey'], 'unknown person');
  });
  v.children.forEach((c, i) => {
    if (!keys.has(c.personKey)) bad(['children', i, 'personKey'], 'unknown person');
    if (c.parentKey && !members.some((m) => m.key === c.parentKey && !CHILD_ROLES.includes(m.roleInHousehold))) bad(['children', i, 'parentKey'], 'the parent must be an adult of the form');
  });
  (v.medical?.persons ?? []).forEach((m, i) => {
    if (!keys.has(m.personKey)) bad(['medical', 'persons', i, 'personKey'], 'unknown person');
    // Evacuation (tag and program rules read it): a missing date is never guessed.
    // In Gaza the question is not asked.
    if (opts.country !== 'GZ' || m.evacuated !== undefined) checkEvacuation(m, ['medical', 'persons', i], bad, opts.asOf);
  });

  // consent: one entry per person, no unknown or repeated entries, both acknowledgements
  const seen = new Set<string>();
  v.consent.perPerson.forEach((c, i) => {
    if (!keys.has(c.personKey)) bad(['consent', 'perPerson', i, 'personKey'], 'unknown person');
    if (seen.has(c.personKey)) bad(['consent', 'perPerson', i, 'personKey'], 'duplicate consent entry');
    seen.add(c.personKey);
  });
  for (const m of members) if (!seen.has(m.key)) bad(['consent', 'perPerson'], `consent entry missing for ${m.key}`);
  if (!v.consent.wakalahAcknowledged && !v.consent.wakalahDeferred) bad(['consent', 'wakalahAcknowledged'], 'the wakalah must be acknowledged');
  if (!v.consent.privacyAcknowledged) bad(['consent', 'privacyAcknowledged'], 'the privacy notice must be acknowledged');

  // required fields per family type
  if (!v.address.governorate) bad(['address', 'governorate'], 'required');
  if (!v.address.area && !opts.areaOptional) bad(['address', 'area'], 'required');
  const heads = members.filter((m) => m.roleInHousehold === 'head');
  if (heads.length !== 1) bad(['units'], 'exactly one member must have the role head');
  const head = heads[0];
  const kids = members.filter((m) => CHILD_ROLES.includes(m.roleInHousehold));
  const adults = members.filter((m) => !CHILD_ROLES.includes(m.roleInHousehold));
  const t = v.familyType;
  if ((t === 'no_children' || t === 'elderly') && kids.length > 0) bad(['units'], `${t} has no children`);
  if (t === 'elderly' && members.length !== 1) bad(['units'], 'elderly is one person living alone');
  if (t !== 'no_children' && t !== 'elderly' && kids.length === 0) bad(['units'], 'at least one child is required');
  // The public form has no "another child" to choose, so there only the head is compared.
  const notYounger = childrenNotYounger(t, members, { headOnly: v.consent.wakalahDeferred });
  const places = v.units.flatMap((u, ui) => u.members.map((_, mi) => ['units', ui, 'members', mi, 'dob']));
  for (const i of notYounger) bad(places[i]!, CHILD_NOT_YOUNGER);
  if (t === 'two_parents') {
    if (!head || head.gender !== 'male' || head.maritalStatus !== 'married') bad(['units'], 'the head of a two-parent family is a married man');
    if (!adults.some((m) => m.roleInHousehold === 'spouse' && m.gender === 'female')) bad(['units'], 'a two-parent family needs the wife');
  }
  if (t === 'single_mother' && head && head.gender !== 'female') bad(['units'], 'the head of a single-mother family is a woman');
  if (t === 'single_father' && head && head.gender !== 'male') bad(['units'], 'the head of a single-father family is a man');
  if ((t === 'single_mother' || t === 'single_father') && !v.fatherDetails?.status) {
    bad(['fatherDetails', 'status'], 'the other parent status is required');
  }
  if (t === 'kin' || t === 'nonkin') {
    const c = v.caretaker;
    if (!c) bad(['caretaker'], 'required for caretaker families');
    else {
      if (c.related !== (t === 'kin')) bad(['caretaker', 'related'], `must be ${t === 'kin'} for ${t}`);
      if (t === 'kin' && !c.relationship) bad(['caretaker', 'relationship'], 'required');
      if (t === 'nonkin' && !c.description) bad(['caretaker', 'description'], 'required');
      if (!c.fatherStatus) bad(['caretaker', 'fatherStatus'], 'required');
      if (!c.motherStatus) bad(['caretaker', 'motherStatus'], 'required');
      if (!c.careSince) bad(['caretaker', 'careSince'], 'required');
      if (!c.expectedLength) bad(['caretaker', 'expectedLength'], 'required');
    }
  }
  const statuses: Array<[(string | number)[], { status: string; explanation?: string | undefined } | undefined]> = [
    [['fatherDetails', 'status'], v.fatherDetails?.status],
    [['caretaker', 'fatherStatus'], v.caretaker?.fatherStatus],
    [['caretaker', 'motherStatus'], v.caretaker?.motherStatus],
  ];
  for (const [path, s] of statuses) if (s?.status === 'other' && !s.explanation) bad([...path, 'explanation'], 'explain the status');

  // The name in Arabic or in English, and for adults the ID number or why there is none. The ID number of the public form follows the form
  // settings (makeValidatedIntakeSchema).
  const online = v.consent.wakalahDeferred === true;
  v.units.forEach((u, ui) => u.members.forEach((m, mi) => {
    const at = (f: string) => ['units', ui, 'members', mi, f];
    if (!m.nameArParts && !m.nameEnParts) bad(at('nameArParts'), 'required');
    if (!online && !CHILD_ROLES.includes(m.roleInHousehold) && !m.idNumber && !m.noIdReason && !opts.sealedIdKeys?.has(m.key)) bad(at('idNumber'), 'required');
  }));
}

/** A form version's questions (resolveForm), and the member keys whose ID number is already sealed (an ID the payload no longer carries). */
export interface IntakeFormRules {
  resolved: Record<string, ResolvedQuestion>;
  sealedIdKeys?: ReadonlySet<string>;
}

const STAFF_DEFAULTS = resolveForm({}, 'staff');

/**
 * makeIntakeInputSchema plus the cross-field checks of refineIntake; what the API validates a submit with.
 * With `resolved` (a form version's questions), only what differs from today's staff defaults changes: an optional area, housing or
 * relationship may be left empty (a missing relationship is stored as other_adult: the column has no empty value). Wealth amounts stay required whenever a person has income or assets (the wealth object is sent only then).
 * With `list` (the country and whether the form has the medical section) the whole question list applies too; everything that takes a
 * submit gives it. `asOf` is the day the "in the past" and "in the future" checks compare with: the day a phone registration was signed, default today.
 */
export function makeValidatedIntakeSchema(countryPhoneCode?: string, resolved?: Record<string, ResolvedQuestion>, sealedIdKeys?: ReadonlySet<string>, asOf?: Date, list?: { country: string; medical: boolean; gazaArrival?: boolean | undefined }) {
  const base = makeIntakeInputSchema(countryPhoneCode, asOf);
  const answers = (v: IntakeInput, ctx: z.RefinementCtx) => {
    if (!list) return;
    checkAnswers(v, { ...list, asOf, phoneCode: countryPhoneCode, required: (id) => (resolved ?? STAFF_DEFAULTS)[id]?.required === true }, (path, message) => ctx.addIssue({ code: 'custom', path, message }));
  };
  if (!resolved) return base.superRefine((v, ctx) => { refineIntake(v, ctx, { asOf, sealedIdKeys, country: list?.country }); answers(v, ctx); });
  const optional = (id: string) => STAFF_DEFAULTS[id]!.required && resolved[id]?.required === false;
  const relaxed = base.extend({ housing: optional('housing') ? z.enum(HOUSING).optional() : z.enum(HOUSING) }) as unknown as typeof base;
  const roleOptional = optional('member.role');
  const withRoles = (v: unknown): unknown => {
    if (!roleOptional || !v || typeof v !== 'object' || !Array.isArray((v as { units?: unknown }).units)) return v;
    const o = v as { units: Array<{ members?: unknown }> };
    return {
      ...o,
      units: o.units.map((u) => (u && typeof u === 'object' && Array.isArray(u.members)
        ? { ...u, members: u.members.map((m: Record<string, unknown>) => (m && typeof m === 'object' && !m.roleInHousehold ? { ...m, roleInHousehold: 'other_adult' } : m)) }
        : u)),
    };
  };
  return z.preprocess(withRoles, relaxed.superRefine((v, ctx) => {
    refineIntake(v, ctx, { areaOptional: optional('area'), asOf, sealedIdKeys, country: list?.country });
    // staff entry always needs the ID number (refineIntake); on the public form it is a setting
    if (v.consent.wakalahDeferred && resolved['member.idNumber']?.required) {
      v.units.forEach((u, ui) => u.members.forEach((m, mi) => {
        if (!CHILD_ROLES.includes(m.roleInHousehold) && !m.idNumber && !m.noIdReason && !sealedIdKeys?.has(m.key)) ctx.addIssue({ code: 'custom', path: ['units', ui, 'members', mi, 'idNumber'], message: 'required' });
      }));
    }
    answers(v, ctx);
  })) as unknown as ReturnType<typeof base.superRefine>;
}

/**
 * Everything that keeps a form from being submitted, in one go: unlike a parse, a missing date of birth does not hide the rest. The first
 * problem of each place only. For the forms; the server's answer to a submit is makeValidatedIntakeSchema.
 */
export function intakeProblems(
  payload: unknown, o: { phoneCode?: string | undefined; resolved?: Record<string, ResolvedQuestion> | undefined; sealedIdKeys?: ReadonlySet<string>; asOf?: Date; list: { country: string; medical: boolean; gazaArrival?: boolean | undefined } },
): Array<{ path: (string | number)[]; message: string }> {
  const parsed = makeValidatedIntakeSchema(o.phoneCode, o.resolved, o.sealedIdKeys, o.asOf, o.list).safeParse(payload);
  if (parsed.success) return [];
  const found: Array<{ path: (string | number)[]; message: string }> = parsed.error.issues.map((i) => ({ path: i.path, message: i.message }));
  const base = makeIntakeInputSchema(o.phoneCode, o.asOf).safeParse(payload);
  if (!base.success) {
    // the checks across the form did not run: run them on the answers as they stand
    const raw = payload as IntakeInput;
    const v = { ...raw, children: raw.children ?? [], documents: raw.documents ?? [], missingDocuments: raw.missingDocuments ?? [], answers: { family: raw.answers?.family ?? {}, people: raw.answers?.people ?? {}, aid: raw.answers?.aid ?? [] } };
    const add = (path: (string | number)[], message: string) => { found.push({ path, message }); };
    const settings = o.resolved ?? STAFF_DEFAULTS;
    refineIntake(v, { addIssue: (i: { path?: (string | number)[]; message?: string }) => add(i.path ?? [], i.message ?? '') } as unknown as z.RefinementCtx, {
      areaOptional: settings.area?.required === false, asOf: o.asOf, sealedIdKeys: o.sealedIdKeys, country: o.list.country,
    });
    checkAnswers(v, { ...o.list, asOf: o.asOf, phoneCode: o.phoneCode, required: (id) => settings[id]?.required === true }, add);
  }
  const seen = new Set<string>();
  // several rules speak about the family as a whole (path "units"): each is its own problem
  return found.filter((p) => { const k = p.path.join('.') + (p.path.length === 1 ? p.message : ''); return !seen.has(k) && !!seen.add(k); });
}

/** Profile edit of the evacuation answers only (PATCH /api/persons/:id/evacuation): same rules as intake. */
export const EvacuationUpdateSchema = z.object({ evacuated: z.boolean(), evacuatedOn: isoDate.optional() }).strict()
  .superRefine((v, ctx) => checkEvacuation(v, [], (path, message) => ctx.addIssue({ code: 'custom', path, message })));
export type EvacuationUpdate = z.output<typeof EvacuationUpdateSchema>;

/** PATCH /api/households/:id/would-rent. */
export const WouldRentSchema = z.object({ wouldRent: z.enum(['yes', 'no', 'unsure']) }).strict();
export type WouldRentInput = z.output<typeof WouldRentSchema>;
