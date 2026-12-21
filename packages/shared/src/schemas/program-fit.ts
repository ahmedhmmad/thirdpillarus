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
/** Programs that ask more on Confirm. */
export type FitExtras = 'general_cash' | 'orphan' | null;

/**
 * Program codes that ask more on Confirm. No migration seeds programs; these are the codes the existing programs and fixtures use
 * (web e2e fixtures: `general_cash`, `cash`, `orphan`; db tests: `ORPH`). Matched exactly, ignoring case. A new code must be added here.
 */
export const GENERAL_CASH_CODES: ReadonlyArray<string> = ['general_cash', 'cash'];
export const ORPHAN_SPONSORSHIP_CODES: ReadonlyArray<string> = ['orphan', 'orph'];

/** Which extra questions a program asks, from its exact code. */
export function fitExtrasOf(code: string): FitExtras {
  const c = code.toLowerCase();
  if (GENERAL_CASH_CODES.includes(c)) return 'general_cash';
  if (ORPHAN_SPONSORSHIP_CODES.includes(c)) return 'orphan';
  return null;
}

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
  reasons: FitReason[];
  decision: {
    decision: FitDecision; reason: NotNowReason | null; reasonText: string | null;
    extra: { purpose?: string; amount?: string }; childPersonIds: string[];
  } | null;
}
export interface ProgramFit {
  householdId: string;
  householdStatus: string;
  submittedAt: string | null;
  snapshot: { familyType: string | null; memberCount: number; governorate: string | null; housing: string | null; tags: Array<{ key: string; nameEn: string; nameAr: string }> };
  programs: FitProgram[];
  /** Active programs of the country the rules did not suggest, for "+ Add a program". */
  others: Array<{ programId: string; nameEn: string; nameAr: string }>;
  /** Children under 18 with the Orphan tag. */
  orphanChildren: Array<{ personId: string; nameEn: string | null; nameAr: string | null; ageYears: number }>;
  outsideAid: OutsideAidEntry[];
}
