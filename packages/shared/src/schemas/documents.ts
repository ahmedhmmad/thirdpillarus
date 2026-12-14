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

/** 'assistance' holds proof of delivery for assistance events (db/migrations/0030_assistance.sql); 'distribution' holds signed sheets (Phase 3b); only 'medical' needs the medical permission. */
export const DOCUMENT_AREAS = ['general', 'medical', 'assistance', 'distribution'] as const;
export type DocumentArea = (typeof DOCUMENT_AREAS)[number];
/** Upload fields of the forms; each maps to at most one default document type (db/migrations/0021_documents.sql). */
export const UPLOAD_FIELDS = [
  'portrait_photo', 'id_document', 'birth_certificate', 'visa', 'lease', 'death_certificate', 'guardianship',
  'other_documents', 'partner_mou', 'partner_legal', 'project_proposal',
] as const;

const typeName = z.string().trim().min(1).max(200);

export const DocumentTypeCreateSchema = z.object({
  nameAr: typeName,
  nameEn: typeName,
  area: z.enum(DOCUMENT_AREAS),
});
export type DocumentTypeCreateInput = z.output<typeof DocumentTypeCreateSchema>;

/** The area of a type never changes: documents are filed and protected by it. */
export const DocumentTypePatchSchema = z
  .object({
    nameAr: typeName,
    nameEn: typeName,
    active: z.boolean(),
    /** The upload fields that default to this type (replaces the current set). Medical types take none. */
    defaultFor: z.array(z.enum(UPLOAD_FIELDS)).refine((a) => new Set(a).size === a.length, 'fields must not repeat'),
  })
  .partial()
  .strict()
  .refine((o) => Object.keys(o).length > 0, 'nothing to change');
export type DocumentTypePatchInput = z.output<typeof DocumentTypePatchSchema>;
