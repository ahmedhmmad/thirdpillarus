import { z } from 'zod';
import { reasonSchema } from './common';

export const CountrySettingsPatchSchema = z.object({
  settings: z.record(z.string(), z.unknown()),
  reason: reasonSchema.optional(),
});
export type CountrySettingsPatch = z.output<typeof CountrySettingsPatchSchema>;

export const CountryLockSchema = z.object({ reason: reasonSchema });
export type CountryLockInput = z.output<typeof CountryLockSchema>;
