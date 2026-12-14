import { z } from 'zod';
import { uuidSchema } from './common';

export const CreateProgramSchema = z.object({
  code: z.string().trim().regex(/^[a-z0-9_]{2,40}$/, 'lowercase letters, digits and underscores'),
  nameAr: z.string().trim().min(1).max(200),
  nameEn: z.string().trim().min(1).max(200),
  active: z.boolean().default(true),
  /** One-time aid (logged in Log assistance's One-off mode, no enrollment needed). Default: monthly. */
  oneOff: z.boolean().default(false),
});
export type CreateProgramInput = z.output<typeof CreateProgramSchema>;

/** PATCH /api/programs/:id: System Admin marks a program one-time or monthly. */
export const PatchProgramSchema = z.object({ oneOff: z.boolean() });
export type PatchProgramInput = z.output<typeof PatchProgramSchema>;

export const AttachProgramCountrySchema = z.object({ countryId: uuidSchema });
export type AttachProgramCountryInput = z.output<typeof AttachProgramCountrySchema>;
