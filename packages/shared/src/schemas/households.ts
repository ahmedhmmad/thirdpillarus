import { z } from 'zod';
import { HOUSEHOLD_INTAKE_SOURCES } from './public';
import { reasonSchema, uuidSchema } from './common';
import { HOUSEHOLD_STATUSES, IsoDateSchema, ROLE_IN_HOUSEHOLD, SCHOOLING } from './families';
import { normalizePhone } from '../phone';

export const INTAKE_SOURCES = ['staff', 'import'] as const;
export const MARITAL_STATUSES = ['single', 'married', 'divorced', 'widowed'] as const;

/** Query of GET /api/households. `zakat` filters on the head's current outcome; `programId` matches current enrollments (active or waiting list). */
export const HouseholdListQuerySchema = z.object({
  status: z.enum(HOUSEHOLD_STATUSES).optional(),
  zakat: z.string().trim().min(1).max(50).optional(),
  programId: uuidSchema.optional(),
  source: z.enum(HOUSEHOLD_INTAKE_SOURCES).optional(),
  q: z.string().trim().max(200).optional(),
});
export type HouseholdListQuery = z.output<typeof HouseholdListQuerySchema>;

/**
 * `countryIds` of the Beneficiaries reads (list, summary, CSV, review counts): one or more country ids, comma separated or repeated.
 * Left out, the read stays in the country of the x-country-id header.
 */
export const CountryIdsQuerySchema = z.preprocess(
  (v) => (v === undefined ? undefined : [...new Set((Array.isArray(v) ? v : [v]).flatMap((x) => String(x).split(',')).map((x) => x.trim().toLowerCase()).filter(Boolean))]),
  z.array(uuidSchema).min(1).max(50).optional(),
);

/** GET /api/households/summary: people on record in the countries, and how many families match the list's filter. */
export const HouseholdSummarySchema = z.object({ adults: z.number().int(), dependents: z.number().int(), total: z.number().int() });
export type HouseholdSummary = z.output<typeof HouseholdSummarySchema>;

const name = z.string().trim().min(1).max(200);
/** '' and null clear a value. */
const clearable = <T extends z.ZodTypeAny>(s: T) => z.preprocess((v) => (typeof v === 'string' && v.trim() === '' ? null : v), s.nullable());

function phoneField(countryPhoneCode?: string) {
  return clearable(
    z.string().trim().transform((raw, ctx) => {
      const p = normalizePhone(raw, countryPhoneCode);
      if (!p) ctx.addIssue({ code: 'custom', message: 'invalid phone number' });
      return p ?? z.NEVER;
    }),
  );
}

const idNumberField = z.string().max(64).nullable();

/** PATCH /api/persons/:id: only the keys present change; null (or '') clears an optional value. */
export function makePersonPatchSchema(countryPhoneCode?: string) {
  return z
    .object({
      nameAr: name.nullable(),
      nameEn: name.nullable(),
      dob: IsoDateSchema,
      gender: z.enum(['male', 'female']),
      maritalStatus: z.enum(MARITAL_STATUSES).nullable(),
      idNumber: idNumberField,
      phone: phoneField(countryPhoneCode),
      deceased: z.boolean(),
      confirmDuplicates: z.boolean(),
    })
    .partial()
    .strict()
    .refine((v) => Object.keys(v).some((k) => k !== 'confirmDuplicates'), { message: 'nothing to change' });
}
export type PersonPatchInput = z.output<ReturnType<typeof makePersonPatchSchema>>;

/** POST /api/households/:id/members. The head changes only through the head endpoint. */
export function makeAddMemberSchema(countryPhoneCode?: string) {
  return z
    .object({
      nameAr: name.optional(),
      nameEn: name.optional(),
      dob: IsoDateSchema,
      gender: z.enum(['male', 'female']),
      maritalStatus: z.enum(MARITAL_STATUSES).optional(),
      idNumber: idNumberField.optional(),
      phone: phoneField(countryPhoneCode).optional(),
      roleInHousehold: z.enum(ROLE_IN_HOUSEHOLD).exclude(['head']),
      relationToHead: z.string().trim().min(1).max(100).optional(),
      schooling: z.enum(SCHOOLING).optional(),
      confirmDuplicates: z.boolean().optional(),
    })
    .strict()
    .refine((v) => v.nameAr || v.nameEn, { path: ['nameAr'], message: 'name_ar or name_en is required' });
}
export type AddMemberInput = z.output<ReturnType<typeof makeAddMemberSchema>>;

export const ChangeHeadSchema = z.object({ personId: uuidSchema, reason: reasonSchema }).strict();
export type ChangeHeadInput = z.output<typeof ChangeHeadSchema>;

export const AddNoteSchema = z.object({ body: z.string().trim().min(1).max(5000), personId: uuidSchema.optional() }).strict();
export type AddNoteInput = z.output<typeof AddNoteSchema>;
