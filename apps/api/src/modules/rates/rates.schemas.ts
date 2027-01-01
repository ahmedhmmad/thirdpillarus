import { z } from 'zod';
import { normalizeDigits } from '@bms/shared';

const digits = (s: unknown) => (typeof s === 'string' ? normalizeDigits(s).trim() : s);
const decimalText = z.preprocess(digits, z.string().regex(/^\d+(\.\d+)?$/, 'must be a positive decimal'));
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'must be YYYY-MM-DD');
const currency = z.string().regex(/^[A-Z]{3}$/);

export const EnterRateSchema = z
  .object({
    rateDate: date,
    currency,
    countryId: z.string().uuid().nullish(),
    usdPerUnit: decimalText.optional(),
    metal: z
      .object({
        price: decimalText,
        priceCurrency: currency,
        unit: z.enum(['gram', 'troy_ounce']),
        karat: z.union([z.literal(24), z.literal(21), z.literal(18)]),
        fxUsdPerUnit: decimalText.optional(),
      })
      .optional(),
    source: z.enum(['manual', 'feed']).default('manual'),
    reason: z.string().trim().min(1).optional(),
  })
  .refine((v) => (v.usdPerUnit === undefined) !== (v.metal === undefined), {
    message: 'provide exactly one of usdPerUnit or metal',
  });
export type EnterRateInput = z.output<typeof EnterRateSchema>;

export const ConfirmDaySchema = z.object({
  date,
  countryId: z.string().uuid().nullish(),
  reasons: z.record(z.string().trim().min(1)).default({}),
});
export type ConfirmDayInput = z.output<typeof ConfirmDaySchema>;

export const RateForQuerySchema = z.object({
  currency,
  date,
  countryId: z.string().uuid().optional(),
});

export const NisabQuerySchema = z.object({ countryId: z.string().uuid().optional() });
