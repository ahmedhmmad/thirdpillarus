import { z } from 'zod';

export const IMPORT_FIELDS = [
  'householdKey', 'isHead', 'nameAr', 'nameEn', 'dob', 'gender', 'phone', 'idNumber', 'relation', 'programCodes', 'status', 'messagingConsent',
] as const;
export type ImportField = (typeof IMPORT_FIELDS)[number];
export const IMPORT_STATUSES = ['current', 'applicant'] as const;
export const MAX_IMPORT_ROWS = 5000;
export const MAX_IMPORT_BYTES = 5 * 1024 * 1024;

/** Maps an IMPORT_FIELD to a CSV column header. */
export const ImportMappingSchema = z.object({
  columns: z.record(z.enum(IMPORT_FIELDS), z.string().min(1)),
  includeDuplicates: z.boolean().default(false),
});
export type ImportMapping = z.output<typeof ImportMappingSchema>;
