import { z } from 'zod';
import { CURRENCY_CODES } from '../currencies';
import { normalizeDigits } from '../digits';
import { Money } from '../money';
import { normalizePhone } from '../phone';

export const FAMILY_TYPES = ['two_parents', 'single_mother', 'single_father', 'kin', 'nonkin', 'no_children', 'elderly'] as const;
export const HOUSEHOLD_STATUSES = ['draft', 'pending_review', 'active', 'active_imported', 'waiting_list', 'denied', 'inactive'] as const;
export const ROLE_IN_HOUSEHOLD = ['head', 'spouse', 'child', 'other_child', 'parent', 'sibling', 'other_adult'] as const;
export const TRI = ['yes', 'no', 'unsure'] as const;
export const HOUSING = ['renting', 'sharing', 'homeless', 'hospital', 'owned', 'damaged', 'displaced', 'other'] as const;
export const SCHOOLING = ['in_school', 'not_in_school', 'too_young', 'university'] as const;
export const PARENT_STATUS = ['deceased', 'missing', 'detention', 'separated_here', 'separated_elsewhere', 'unable', 'remarried', 'abandoned', 'unknown', 'other'] as const;
export const WAKALAH_SCOPES = ['orphan', 'rent', 'school', 'other'] as const;
export const CONSENT_METHODS = ['signature', 'thumbprint', 'verbal_witness'] as const;
export const DOC_MISSING_REASONS = ['lost', 'elsewhere', 'being_issued', 'never_had', 'other'] as const;

export type FamilyType = (typeof FAMILY_TYPES)[number];
export type HouseholdStatus = (typeof HOUSEHOLD_STATUSES)[number];
export type RoleInHousehold = (typeof ROLE_IN_HOUSEHOLD)[number];
export type Tri = (typeof TRI)[number];
export type ParentStatus = (typeof PARENT_STATUS)[number];
export type WakalahScope = (typeof WAKALAH_SCOPES)[number];
export type ConsentMethod = (typeof CONSENT_METHODS)[number];

export const TriSchema = z.enum(TRI);

const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'expected YYYY-MM-DD')
  .refine((s) => {
    const d = new Date(`${s}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
  }, 'not a calendar date');
export const IsoDateSchema = isoDate;

const nameText = z.string().trim().min(1).max(200);

/** Money amount as ASCII decimal text, >= 0; Arabic-Indic digits accepted. */
const nonNegativeAmount = z.preprocess(
  (v) => (typeof v === 'string' ? normalizeDigits(v.trim()) : v),
  z.string().superRefine((s, ctx) => {
    if (!/^\d+(\.\d+)?$/.test(s)) ctx.addIssue({ code: 'custom', message: 'expected a non-negative decimal amount' });
  }),
);

export const WealthAnswersSchema = z
  .object({
    currency: z.enum(CURRENCY_CODES),
    monthlyIncome: nonNegativeAmount,
    cash: nonNegativeAmount,
    gold: nonNegativeAmount,
    silver: nonNegativeAmount,
    otherAssets: nonNegativeAmount,
    owedToThem: nonNegativeAmount,
    debts: nonNegativeAmount,
  })
  .strict()
  .superRefine((v, ctx) => {
    for (const k of ['monthlyIncome', 'cash', 'gold', 'silver', 'otherAssets', 'owedToThem', 'debts'] as const) {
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
      nameAr: nameText.optional(),
      nameEn: nameText.optional(),
      dob: isoDate,
      gender: z.enum(['male', 'female']),
      idNumber: z
        .preprocess((v) => (typeof v === 'string' ? normalizeDigits(v).replace(/[\s-]/g, '') : v), z.string().regex(/^\d{5,20}$/, 'digits only'))
        .optional(),
      phone: z
        .string()
        .trim()
        .transform((raw, ctx) => {
          const p = normalizePhone(raw, countryPhoneCode);
          if (!p) ctx.addIssue({ code: 'custom', message: 'invalid phone number' });
          return p ?? z.NEVER;
        })
        .optional(),
      maritalStatus: z.enum(['single', 'married', 'divorced', 'widowed']).optional(),
      muslim: TriSchema,
      sayyid: TriSchema,
      wealth: WealthAnswersSchema.optional(),
      roleInHousehold: z.enum(ROLE_IN_HOUSEHOLD),
      relationToHead: z.string().trim().min(1).max(100).optional(),
    })
    .superRefine((v, ctx) => {
      if (!v.nameAr && !v.nameEn) ctx.addIssue({ code: 'custom', path: ['nameAr'], message: 'name_ar or name_en is required' });
    });
}
export const PersonInputSchema = makePersonInputSchema();
export type PersonInput = z.output<typeof PersonInputSchema>;

const keySchema = z.string().trim().min(1).max(64);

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

export function makeIntakeInputSchema(countryPhoneCode?: string) {
  return z.object({
    familyType: z.enum(FAMILY_TYPES),
    units: z.array(makeFamilyUnitInputSchema(countryPhoneCode)).min(1),
    address: AddressSchema,
    housing: z.enum(HOUSING),
    children: z
      .array(z.object({ personKey: keySchema, schooling: z.enum(SCHOOLING).optional() }))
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
    medical: z.record(z.unknown()).optional(),
    caseWorkerNotes: z.string().trim().max(5000).optional(),
    consent: z.object({
      privacyNoticeVersion: z.string().trim().min(1).max(50),
      wakalahWordingVersion: z.string().trim().min(1).max(50),
      perPerson: z.array(z.object({ personKey: keySchema, agreed: z.boolean() })),
    }),
  });
}
export const IntakeInputSchema = makeIntakeInputSchema();
export type IntakeInput = z.output<typeof IntakeInputSchema>;
