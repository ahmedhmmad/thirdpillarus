import { z } from 'zod';
import { uuidSchema } from './common';

export const CreateProgramSchema = z.object({
  code: z.string().trim().regex(/^[a-z0-9_]{2,40}$/, 'lowercase letters, digits and underscores'),
  nameAr: z.string().trim().min(1).max(200),
  nameEn: z.string().trim().min(1).max(200),
  active: z.boolean().default(true),
});
export type CreateProgramInput = z.output<typeof CreateProgramSchema>;

export const AttachProgramCountrySchema = z.object({ countryId: uuidSchema });
export type AttachProgramCountryInput = z.output<typeof AttachProgramCountrySchema>;
