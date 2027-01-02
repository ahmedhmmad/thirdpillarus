import { z } from 'zod';
import { CURRENCY_CODES } from '../currencies';
import { uuidSchema } from './common';
import { hex64Schema } from './distributions';
import { WakalahTextSchema } from './wakalah-wording';

/** Family registration in the phone app: the contract between the app and the API (docs/plans/2026-12-25-bms-field-intake.md, section 3.1). */

/** A registration can be started, and consent taken, only with a kit at most this old; the same limit as the offline sign-in. */
export const INTAKE_KIT_MAX_AGE_HOURS = 72;
export const INTAKE_FILE_KINDS = ['consent_signature', 'consent_strokes', 'consent_thumbprint', 'document'] as const;
export type IntakeFileKind = (typeof INTAKE_FILE_KINDS)[number];
/** What the server notes on a registration for its reviewer. */
export const INTAKE_FLAGS = ['device_revoked', 'staff_deactivated', 'country_locked', 'clock_gap', 'medical_not_saved'] as const;
export type IntakeFlag = (typeof INTAKE_FLAGS)[number];
export const MAX_INTAKE_FILES = 60;
export const MAX_INTAKE_FILE_BYTES = 2_097_152;
export const INTAKE_FILE_CONTENT_TYPES = {
  consent_signature: 'image/png', consent_strokes: 'application/json', consent_thumbprint: 'image/jpeg', document: 'image/jpeg',
} as const satisfies Record<IntakeFileKind, string>;

/** The version of `intake.consent.privacyText`, the privacy notice of the staff form (web and phone). A new text needs a new version. */
export const STAFF_INTAKE_PRIVACY_VERSION = 'v1.1';

const dateTime = z.string().datetime({ offset: true });
const label = z.string().trim().min(1).max(50);
const bothLanguages = z.object({ textEn: z.string().min(1), textAr: z.string().min(1) });

/** A question of `resolveForm`. */
export const ResolvedQuestionSchema = z.object({
  labelEn: z.string(), labelAr: z.string(), required: z.boolean(), locked: z.boolean(),
  conditional: z.literal(true).optional(), conditionalOn: z.enum(['hasWealth', 'evacuated']).optional(),
});

/** What a phone needs to register families in one country without internet. A locked country answers `wipe: 'lockdown'` and nothing else. */
export const IntakeKitSchema = z.discriminatedUnion('wipe', [
  z.object({ wipe: z.literal('lockdown') }),
  z.object({
    wipe: z.null(),
    /** The server's time. */
    issuedAt: dateTime,
    countryId: uuidSchema,
    countryCode: z.string().min(1),
    phoneCode: z.string().min(1),
    currency: z.enum(CURRENCY_CODES),
    holdsMedical: z.boolean(),
    /** The country's switches for the form. A phone from before them keeps its own defaults. */
    staffIntakeOpen: z.boolean().optional(),
    gazaArrival: z.boolean().optional(),
    displacedHousing: z.boolean().optional(),
    /** The questions are already resolved (`resolveForm(overrides, 'staff')`); version null: no version is published, today's form. */
    form: z.object({ version: z.number().int().positive().nullable(), questions: z.record(ResolvedQuestionSchema) }),
    wakalah: z.object({ label, textEn: WakalahTextSchema, textAr: WakalahTextSchema, approvedAt: dateTime.nullable() }),
    privacyNotice: bothLanguages.extend({ version: label }),
    /** One version covers both boxes: the payload has one `wordingVersion` per person. */
    messaging: z.object({ version: label, whatsapp: bothLanguages, sms: bothLanguages }),
    /** Active types of the area 'general' only. */
    /** `fields`: the upload fields of the form this type is for (IntakeQuestion.field). */
    documentTypes: z.array(z.object({ id: uuidSchema, nameEn: z.string(), nameAr: z.string(), fields: z.array(z.string()) })),
  }),
]);
export type IntakeKit = z.output<typeof IntakeKitSchema>;

/** A photo or signature the phone holds: declared with the registration, uploaded after it is accepted. */
export const IntakeFileDeclSchema = z
  .object({
    id: uuidSchema,
    personKey: z.string().trim().min(1).max(64),
    kind: z.enum(INTAKE_FILE_KINDS),
    documentTypeId: uuidSchema.optional(),
    sha256: hex64Schema,
    size: z.number().int().min(1).max(MAX_INTAKE_FILE_BYTES),
    contentType: z.enum(['image/png', 'image/jpeg', 'application/json']),
  })
  .superRefine((f, ctx) => {
    const bad = (path: string, message: string) => ctx.addIssue({ code: 'custom', path: [path], message });
    if (f.kind === 'document' && !f.documentTypeId) bad('documentTypeId', 'a document needs its type');
    if (f.kind !== 'document' && f.documentTypeId) bad('documentTypeId', 'only a document has a type');
    if (f.contentType !== INTAKE_FILE_CONTENT_TYPES[f.kind]) bad('contentType', `must be ${INTAKE_FILE_CONTENT_TYPES[f.kind]}`);
  });
export type IntakeFileDecl = z.output<typeof IntakeFileDeclSchema>;

/** A finished registration in the phone's sync batch. It belongs to a country, not to a distribution. */
export const IntakeSyncItemSchema = z.object({
  type: z.literal('intake'),
  countryId: uuidSchema,
  intake: z.object({
    /** Becomes the id of the submission, so sending it twice never makes two families. */
    id: uuidSchema,
    /** When the last consent was given: ages, the start of the wakalah and the wording check follow this moment. */
    signedAt: dateTime,
    formVersion: z.number().int().positive().nullable(),
    /** The IntakeInput shape, plain ID numbers allowed; checked by makeValidatedIntakeSchema on the server, not here. */
    payload: z.record(z.unknown()),
    files: z.array(IntakeFileDeclSchema).max(MAX_INTAKE_FILES),
  }),
});
export type IntakeSyncItem = z.output<typeof IntakeSyncItemSchema>;

export const IntakeFilePresignSchema = z.object({
  fileId: uuidSchema, sha256: hex64Schema, size: z.number().int().min(1).max(MAX_INTAKE_FILE_BYTES), contentType: z.string().min(1).max(100),
});
export type IntakeFilePresign = z.output<typeof IntakeFilePresignSchema>;
export const IntakeFileCompleteSchema = z.object({ fileId: uuidSchema });
export type IntakeFileComplete = z.output<typeof IntakeFileCompleteSchema>;
