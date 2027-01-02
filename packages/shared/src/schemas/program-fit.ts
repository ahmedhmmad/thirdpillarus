import { z } from 'zod';
import type { OutsideAidEntry } from './outside-aid';

/**
 * Program fit (Phase 5b, Task 6): step 2 of 3 after intake. Rules only suggest; staff decide per program.
 * Not now needs one of 5 reasons ("other" needs words). General Cash asks purpose and amount on Confirm;
 * Orphan Sponsorship asks which children (under 18 with the Orphan tag) to put forward. Those two are checked by the API.
 */
export const FIT_DECISIONS = ['confirm', 'waitlist', 'not_now'] as const;
export type FitDecision = (typeof FIT_DECISIONS)[number];
export const NOT_NOW_REASONS = ['criteria', 'family_declined', 'other_organisation', 'no_funding', 'other'] as const;
export type NotNowReason = (typeof NOT_NOW_REASONS)[number];
export type FitStrength = 'strong' | 'possible' | 'available';
/** Programs that ask more on Confirm: the children ('orphan'), the cash purpose and amount ('general_cash'), or both. */
export type FitExtras = 'general_cash' | 'orphan' | 'both' | null;

/** What a program asks on Confirm, from its settings (programs.choose_children / extra_cash_details), never from its code. */
export function fitExtrasOf(p: { chooseChildren: boolean; extraCashDetails: boolean }): FitExtras {
  if (p.chooseChildren && p.extraCashDetails) return 'both';
  if (p.chooseChildren) return 'orphan';
  if (p.extraCashDetails) return 'general_cash';
  return null;
}
/** Confirm asks which children to put forward. */
export const asksChildren = (e: FitExtras): boolean => e === 'orphan' || e === 'both';
/** Confirm asks what the cash is for and the amount. */
export const asksCash = (e: FitExtras): boolean => e === 'general_cash' || e === 'both';

const amount = z.string().trim().regex(/^\d{1,16}(\.\d{1,2})?$/, 'expected a non-negative decimal amount');

export const FitDecisionInputSchema = z.object({
  programId: z.string().uuid(),
  decision: z.enum(FIT_DECISIONS),
  reason: z.enum(NOT_NOW_REASONS).optional(),
  reasonText: z.string().trim().max(500).optional(),
  extra: z.object({ purpose: z.string().trim().min(1).max(300), amount }).strict().optional(),
  childPersonIds: z.array(z.string().uuid()).max(50).optional(),
}).strict().superRefine((v, ctx) => {
  if (v.decision === 'not_now' && !v.reason) ctx.addIssue({ code: 'custom', path: ['reason'], message: 'not now needs a reason' });
  if (v.decision !== 'not_now' && v.reason) ctx.addIssue({ code: 'custom', path: ['reason'], message: 'a reason is only for not now' });
  if (v.reason === 'other' && !v.reasonText) ctx.addIssue({ code: 'custom', path: ['reasonText'], message: 'the other reason needs words' });
});
export type FitDecisionInput = z.output<typeof FitDecisionInputSchema>;

/** The whole list of decisions; a program left out has no decision (open). */
export const SaveProgramFitSchema = z.object({
  decisions: z.array(FitDecisionInputSchema).max(100)
    .refine((d) => new Set(d.map((x) => x.programId)).size === d.length, { message: 'programs must not repeat' }),
}).strict();
export type SaveProgramFitInput = z.output<typeof SaveProgramFitSchema>;

export interface FitReason { textEn: string; textAr: string; met: true | 'unknown' }
export interface FitProgram {
  programId: string;
  code: string;
  nameEn: string;
  nameAr: string;
  strength: FitStrength;
  /** Added by staff: the rules did not suggest it. */
  addedByHand: boolean;
  extras: FitExtras;
  /** Confirm offers every member of the family (`members`), not only the children tagged Orphan (`orphanChildren`). */
  anyMember: boolean;
  reasons: FitReason[];
  /** The family is in the program or on its waiting list: the page says so and suggests nothing. */
  enrolment: 'active' | 'waiting_list' | null;
  decision: {
    decision: FitDecision; reason: NotNowReason | null; reasonText: string | null;
    extra: { purpose?: string; amount?: string }; childPersonIds: string[];
  } | null;
}
export interface FitChild { personId: string; nameEn: string | null; nameAr: string | null; /** Null: no date of birth recorded. */ ageYears: number | null }
export interface ProgramFit {
  householdId: string;
  householdStatus: string;
  submittedAt: string | null;
  snapshot: { familyType: string | null; memberCount: number; governorate: string | null; housing: string | null; tags: Array<{ key: string; nameEn: string; nameAr: string }> };
  programs: FitProgram[];
  /** Active programs of the country the rules did not suggest, for "+ Add a program". */
  others: Array<{ programId: string; nameEn: string; nameAr: string }>;
  /** Children under 18 with the Orphan tag. */
  orphanChildren: FitChild[];
  /** Every living member, of any age. */
  members: FitChild[];
  outsideAid: OutsideAidEntry[];
  /** An approved family's programs with an open suggestion: only what they ask on Confirm can still be filled in. */
  openSuggestions: string[];
  /** An approved family's other matches: Confirm puts the program forward in Needs review, "Not now" keeps it out. */
  decidable: string[];
}

/** A program an approved family matches and is not in, does not wait for and was not told "Not now" for. `inReview`: it already waits in Needs review. */
export interface ProgramMatch { id: string; nameEn: string; nameAr: string; inReview: boolean }
export interface BacklogFamily { householdId: string; refCode: string | null; head: { nameAr: string | null; nameEn: string | null } | null; people: number; programs: ProgramMatch[] }
/** GET /api/program-backlog: one country's approved families with a match. `families` counts them all and `programs` those of each program, whatever the filter. */
export interface ProgramBacklog { items: BacklogFamily[]; nextCursor: string | null; families: number; programs: Array<{ id: string; nameEn: string; nameAr: string; families: number }> }
