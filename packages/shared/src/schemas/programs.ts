import { z } from 'zod';
import { uuidSchema } from './common';
import { PROGRAM_SHARED_FIELDS, PROGRAM_STATUSES } from './program-settings';

export const CreateProgramSchema = z.object({
  code: z.string().trim().regex(/^[a-z0-9_]{2,40}$/, 'lowercase letters, digits and underscores'),
  nameAr: z.string().trim().min(1).max(200),
  nameEn: z.string().trim().min(1).max(200),
  active: z.boolean().default(true),
  /** Wins over `active`. */
  status: z.enum(PROGRAM_STATUSES).optional(),
  /** One-time aid (logged in Log assistance's One-off mode, no enrollment needed). Default: monthly. */
  oneOff: z.boolean().default(false),
  /** Offered in these countries from the start. */
  countryIds: z.array(uuidSchema).max(50).default([]),
});
export type CreateProgramInput = z.output<typeof CreateProgramSchema>;

/**
 * PATCH /api/programs/:id: what every country shares (names, status, category, label colour, who the aid is given to, the usual kind of
 * aid), and what program fit asks on Confirm: `chooseChildren` (which orphan children to put forward) and `extraCashDetails` (purpose and
 * amount requested). `publicName*`: the name families see instead of the program's own, given in both languages or null in both.
 * `chooseAnyMember`: any member of the family can be chosen, of any age (students), not only the children tagged Orphan. `oneOff` sets every country's frequency to one time, or the one-time ones back to monthly.
 */
export const PatchProgramSchema = z.object({
  nameAr: z.string().trim().min(1).max(200), nameEn: z.string().trim().min(1).max(200), active: z.boolean(),
  oneOff: z.boolean(), chooseChildren: z.boolean(), extraCashDetails: z.boolean(), ...PROGRAM_SHARED_FIELDS,
  status: z.enum(PROGRAM_STATUSES), chooseAnyMember: z.boolean(),
  publicNameAr: z.string().trim().min(1).max(200).nullable(), publicNameEn: z.string().trim().min(1).max(200).nullable(),
}).partial()
  .refine((v) => (v.publicNameAr ?? null) === null === ((v.publicNameEn ?? null) === null) && (v.publicNameAr === undefined) === (v.publicNameEn === undefined),
    { message: 'give the name shown to families in both languages, or in neither', path: ['publicNameEn'] })
  .refine((v) => Object.keys(v).length > 0, { message: 'nothing to change' });
export type PatchProgramInput = z.output<typeof PatchProgramSchema>;

export const AttachProgramCountrySchema = z.object({ countryId: uuidSchema });
export type AttachProgramCountryInput = z.output<typeof AttachProgramCountrySchema>;

export const PROGRAM_MEMBER_STATUSES = ['active', 'waiting_list', 'completed', 'ended'] as const;
export type ProgramMemberStatus = (typeof PROGRAM_MEMBER_STATUSES)[number];

/** GET /api/programs/:id/members and members.csv: optionally only one enrollment status, and only the families whose name, family ID or phone match `q`. */
export const ProgramMembersQuerySchema = z.object({
  status: z.enum(PROGRAM_MEMBER_STATUSES).optional(),
  q: z.preprocess((v) => (typeof v === 'string' && v.trim() === '' ? undefined : v), z.string().trim().max(100).optional()),
});
export type ProgramMembersQuery = z.output<typeof ProgramMembersQuerySchema>;

/** One enrolled household. `covers` is the number of people in the household; `lastAidOn` the latest aid given under this program. */
export const ProgramMemberSchema = z.object({
  householdId: uuidSchema,
  familyId: z.string().nullable(),
  name: z.string(),
  covers: z.number().int(),
  status: z.enum(PROGRAM_MEMBER_STATUSES),
  enrolledOn: z.string(),
  lastAidOn: z.string().nullable(),
  caseWorker: z.string().nullable(),
});
export type ProgramMember = z.output<typeof ProgramMemberSchema>;

export const ProgramMembersViewSchema = z.object({
  program: z.object({ id: uuidSchema, nameEn: z.string(), nameAr: z.string(), activeCount: z.number().int() }),
  /** Families per status, whatever the list is filtered by. */
  counts: z.object({ all: z.number().int(), active: z.number().int(), waiting_list: z.number().int(), completed: z.number().int(), ended: z.number().int() }),
  rows: z.array(ProgramMemberSchema),
});
export type ProgramMembersView = z.output<typeof ProgramMembersViewSchema>;

/**
 * GET /api/programs/active-counts: places taken in the country, by program id: families with an active enrollment, or the children they
 * were enrolled for when the program gives aid to each child. A program with none is left out.
 */
export interface ProgramActiveCounts { counts: Record<string, number> }
