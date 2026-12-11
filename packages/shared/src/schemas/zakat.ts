import { z } from 'zod';
import { reasonSchema, uuidSchema } from './common';
import { TriSchema, WealthAnswersSchema } from './families';

export const ZAKAT_OUTCOMES = ['eligible', 'not_eligible_nisab', 'not_eligible_banu_hashim', 'not_eligible_non_muslim', 'needs_review'] as const;
export type ZakatOutcome = (typeof ZAKAT_OUTCOMES)[number];

const positiveDecimal = z.string().trim().regex(/^\d+(\.\d+)?$/, 'expected a decimal').refine((s) => Number(s) > 0, 'must be > 0');

/** Every field is required: there are no defaults for zakat settings (design section 7). `null` is allowed only where stated. */
export const ZakatSettingsInputSchema = z.object({
  countryId: uuidSchema.nullable(),
  goldNisabGrams: positiveDecimal,
  silverNisabGrams: positiveDecimal,
  thresholdMetal: z.enum(['gold', 'silver']),
  priceSource: z.enum(['global', 'local']),
  banuHashimMayReceive: z.boolean(),
  /** null = ad hoc (no scheduled reassessment); the key itself must be present. */
  reassessMonths: z.union([z.literal(6), z.literal(12), z.literal(24), z.null()]),
  childRule: z.enum(['follow_guardian', 'own_wealth_only']),
  reason: reasonSchema,
  reference: z.string().trim().min(1).max(500),
});
export type ZakatSettingsInput = z.output<typeof ZakatSettingsInputSchema>;

/** What a staff member may record on POST /api/persons/:id/assessments (`recheck` and `import` are written by the system). */
export const ASSESSMENT_CHANGE_KINDS = ['intake', 'change', 'correction'] as const;
export const AssessmentInputSchema = z
  .object({
    answers: z.object({ muslim: TriSchema, sayyid: TriSchema, wealth: WealthAnswersSchema.nullable().optional() }).strict(),
    kind: z.enum(ASSESSMENT_CHANGE_KINDS),
    detail: z.string().trim().min(1).max(1000).optional(),
  })
  .strict();
export type AssessmentInput = z.output<typeof AssessmentInputSchema>;
