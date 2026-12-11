import { z } from 'zod';
import { WakalahBaseSchema, refineWakalahTerms, IsoDateSchema, todayUtc } from './families';
import { reasonSchema, uuidSchema } from './common';

export const RecordWakalahSchema = WakalahBaseSchema.extend({
  wordingVersion: z.string().trim().min(1).max(50),
  /** First day of validity; default today. */
  validFrom: IsoDateSchema.optional(),
  /** Minors of the signer's household to cover as their guardian: one row each, on_behalf_of_minor. */
  onBehalfOf: z.array(uuidSchema).max(30).default([]),
}).superRefine((v, ctx) => {
  refineWakalahTerms(v, ctx);
  if (v.validUntil && v.validUntil < (v.validFrom ?? todayUtc())) ctx.addIssue({ code: 'custom', path: ['validUntil'], message: 'validUntil is before validFrom' });
});
export type RecordWakalahInput = z.output<typeof RecordWakalahSchema>;

export const RevokeWakalahSchema = z.object({ reason: reasonSchema });
export type RevokeWakalahInput = z.output<typeof RevokeWakalahSchema>;
