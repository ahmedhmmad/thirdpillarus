import { z } from 'zod';
import { FormOverridesSchema } from '../forms/catalog';

/** One saved version of a country's intake form settings (Phase 5a). `updatedAt` is exact (microseconds): send it back to save. */
export const FormVersionSchema = z.object({
  id: z.string().uuid(),
  version: z.number().int(),
  status: z.enum(['draft', 'published', 'archived']),
  overrides: FormOverridesSchema,
  note: z.string().nullable(),
  createdBy: z.string().uuid(),
  createdAt: z.string(),
  publishedAt: z.string().nullable(),
  updatedAt: z.string(),
});
export type FormVersion = z.infer<typeof FormVersionSchema>;

export const FormSettingsSchema = z.object({
  published: FormVersionSchema.nullable(),
  draft: FormVersionSchema.nullable(),
  history: z.array(FormVersionSchema),
  /** Questions a tag or program rule reads: locked in the editor, with these rules as the reason. */
  usedBy: z.record(z.string(), z.array(z.object({ kind: z.enum(['tag', 'program']), nameEn: z.string(), nameAr: z.string() }))),
});
export type FormSettings = z.infer<typeof FormSettingsSchema>;

/** `updatedAt`: the draft's updatedAt the admin loaded; a different stored value means another admin saved since. */
export const SaveFormDraftSchema = z.object({ overrides: FormOverridesSchema, updatedAt: z.string().max(40).optional() });
export type SaveFormDraftInput = z.infer<typeof SaveFormDraftSchema>;

export const PublishFormSchema = z.object({ note: z.string().trim().max(500).optional() });
export type PublishFormInput = z.infer<typeof PublishFormSchema>;

export const PublicFormSchema = z.object({ version: z.number().int().nullable(), overrides: FormOverridesSchema });
export type PublicForm = z.infer<typeof PublicFormSchema>;
