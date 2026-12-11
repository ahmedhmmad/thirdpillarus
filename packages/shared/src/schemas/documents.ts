import { z } from 'zod';
import { DOC_MISSING_REASONS } from './families';
import { uuidSchema } from './common';

export const DOCUMENT_CONTENT_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'] as const;
export const MAX_DOCUMENT_BYTES = 10 * 1024 * 1024;

export const UploadDocumentSchema = z.object({
  documentTypeId: uuidSchema,
  contentType: z.enum(DOCUMENT_CONTENT_TYPES),
  size: z.number().int().min(1).max(MAX_DOCUMENT_BYTES),
});
export type UploadDocumentInput = z.output<typeof UploadDocumentSchema>;

export const MissingDocumentSchema = z.object({
  documentTypeId: uuidSchema,
  reason: z.enum(DOC_MISSING_REASONS),
});
export type MissingDocumentInput = z.output<typeof MissingDocumentSchema>;
