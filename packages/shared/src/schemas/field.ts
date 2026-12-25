import { z } from 'zod';
import { uuidSchema } from './common';
import { FieldPolicySchema } from './countries';
import {
  AidItemSchema, CollectionInputSchema, COLLECTION_FILE_KINDS, DISTRIBUTION_STATUSES, FUND_RULES, hex64Schema, RECIPIENT_STATUSES, RECIPIENT_UNITS, SCAN_RESULTS,
  TOKEN_KINDS,
  HOLDER_ROLES,
} from './distributions';
import { IsoDateSchema } from './families';
import { IntakeSyncItemSchema } from './field-intake';
import { LogAssistanceSchema } from './money';

/** Phase 3c: the contracts between the field app and the API. */

const text = (max: number) => z.string().trim().min(1).max(max);
const semver = z.string().regex(/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/, 'a version such as 1.2.3');
const dateTime = z.string().datetime({ offset: true });
const base64 = z.string().regex(/^[A-Za-z0-9+/]+={0,2}$/, 'base64');

export const DEVICE_PLATFORMS = ['android', 'ios'] as const;

export const DeviceRegisterSchema = z.object({
  deviceId: uuidSchema,
  platform: z.enum(DEVICE_PLATFORMS),
  model: text(100),
  osVersion: text(40),
  appVersion: semver,
});
export type DeviceRegisterInput = z.output<typeof DeviceRegisterSchema>;

/** Why an administrator revokes a device or orders it wiped. */
export const DeviceActionSchema = z.object({ reason: text(1000) });
export type DeviceActionInput = z.output<typeof DeviceActionSchema>;

/** Sign-in exchange. The field app sends `client: 'field'` and its device id, and gets a bearer token instead of a cookie. */
export const ExchangeSchema = z
  .object({ idToken: z.string().min(1).max(8192), client: z.enum(['web', 'field']).default('web'), deviceId: uuidSchema.optional() })
  .superRefine((v, ctx) => {
    if (v.client === 'field' && v.deviceId === undefined) {
      ctx.addIssue({ code: 'custom', path: ['deviceId'], message: 'the field app must send its device id (deviceId)' });
    }
  });
export type ExchangeInput = z.output<typeof ExchangeSchema>;

// ---- sync

const ScanDenialSchema = z.object({
  id: uuidSchema,
  tokenHash: hex64Schema.optional(),
  householdId: uuidSchema.optional(),
  stationId: uuidSchema,
  result: z.enum(SCAN_RESULTS),
  reason: text(500).optional(),
  deviceTime: dateTime,
});
/** Who approved, with their PIN, an offline handover at another station (`supervisorId`) or while the hub could not be reached (`hubBypassBy`). */
export const HandoverApprovalsSchema = z.object({ supervisorId: uuidSchema.optional(), hubBypassBy: uuidSchema.optional() });
export const SyncItemSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('collection'), distributionId: uuidSchema, collection: CollectionInputSchema.and(HandoverApprovalsSchema) }),
  z.object({ type: z.literal('scan_denial'), distributionId: uuidSchema, denial: ScanDenialSchema }),
  z.object({
    type: z.literal('hub_collection'), distributionId: uuidSchema,
    collection: CollectionInputSchema.and(HandoverApprovalsSchema),
    relay: z.object({ staffId: uuidSchema, packageId: uuidSchema, token: z.string().min(1).max(512) }),
  }),
  z.object({
    type: z.literal('assistance'), distributionId: uuidSchema,
    /** `deviceTime`: the phone's clock when the aid was logged; the event date comes from the same clock. */
    assistance: z.object({ id: uuidSchema, recipientId: uuidSchema, deviceTime: dateTime.optional(), event: LogAssistanceSchema }),
  }),
  IntakeSyncItemSchema,
]);
export type SyncItem = z.output<typeof SyncItemSchema>;

export const SyncBatchSchema = z.object({ batchId: uuidSchema, deviceId: uuidSchema, items: z.array(SyncItemSchema).min(1).max(100) });
export type SyncBatchInput = z.output<typeof SyncBatchSchema>;

/** `retry`: the server failed on this item alone and saved nothing of it, or the item waits for a normal sign-in (`queue_signin_denied`). The phone keeps it waiting and sends it again. */
export const SYNC_STATUSES = ['accepted', 'replay', 'duplicate', 'rejected', 'retry'] as const;
/** `medical_not_saved`: the sender no longer held `medical`, so a registration was saved without its medical answers. */
export const SYNC_FLAGS = ['needs_review', 'duplicate', 'clock_gap', 'medical_not_saved'] as const;
export const SyncResultSchema = z.object({
  items: z.array(z.object({
    id: uuidSchema,
    status: z.enum(SYNC_STATUSES),
    error: z.string().optional(),
    params: z.record(z.unknown()).optional(),
    flags: z.array(z.enum(SYNC_FLAGS)).optional(),
  })),
});
export type SyncResult = z.output<typeof SyncResultSchema>;

// ---- the offline package

export const FieldDistributionHeaderSchema = z.object({
  id: uuidSchema,
  refCode: z.string(),
  title: z.string(),
  date: IsoDateSchema,
  lateUntil: IsoDateSchema.optional(),
  status: z.enum(DISTRIBUTION_STATUSES),
  unit: z.enum(RECIPIENT_UNITS),
  fundRule: z.enum(FUND_RULES),
  fundingSource: z.enum(['pool', 'held_trust']),
  currency: z.string(),
  stations: z.array(z.object({ id: uuidSchema, name: z.string() })),
  location: z.object({ name: z.string(), address: z.string() }),
});
export type FieldDistributionHeader = z.output<typeof FieldDistributionHeaderSchema>;

export const FieldRecipientSchema = z.object({
  id: uuidSchema,
  householdId: uuidSchema,
  householdRef: z.string(),
  displayName: z.string(),
  size: z.number().int().min(0),
  stationId: uuidSchema,
  status: z.enum(RECIPIENT_STATUSES),
  fundRule: z.enum(FUND_RULES),
  eligibleForFund: z.boolean(),
  eligibilityId: uuidSchema.optional(),
  wakalah: z.object({ id: uuidSchema, scopes: z.array(z.string()), validFrom: IsoDateSchema, validTo: IsoDateSchema }).optional(),
  amount: z.object({ items: z.array(AidItemSchema) }),
  tokenHashes: z.array(z.object({ hash: hex64Schema, kind: z.enum(TOKEN_KINDS), revoked: z.boolean(), distributionId: uuidSchema.optional(), holder: z.object({ personId: uuidSchema, name: z.string(), role: z.enum(HOLDER_ROLES) }).optional() })),
  people: z.array(z.object({ id: uuidSchema, name: z.string(), role: z.string(), mayCollect: z.boolean(), thumbnail: base64.optional() })),
  mayReceive: z.array(z.object({ name: z.string(), note: z.string() })),
});
export type FieldRecipient = z.output<typeof FieldRecipientSchema>;

export const PackageManifestSchema = z.object({
  hubToken: z.string().min(1).max(512).optional(),
  packageId: uuidSchema,
  distributionId: uuidSchema,
  generatedAt: dateTime,
  chunkCount: z.number().int().min(0),
  chunkSha256: z.array(hex64Schema),
  publicKeyId: z.string().min(1),
  signature: base64,
});
export type PackageManifest = z.output<typeof PackageManifestSchema>;

/** The registered hub that scanners may use: its phone and the SHA-256 pin of its certificate. */
export const FieldHubSchema = z.object({ deviceId: uuidSchema, fingerprint: hex64Schema });
export type FieldHub = z.output<typeof FieldHubSchema>;
/** `none`: no phone hosts now (never registered, released, or it can no longer host). `not_assigned`: this person is not on the staff list. */
export const HUB_STATES = ['ready', 'none', 'not_assigned'] as const;

export const PackageChunkSchema = z.object({
  attachments: z.literal(true).optional(),
  heldReview: z.literal(true).optional(),
  assistanceProgramId: uuidSchema.optional(),
  index: z.number().int().min(0), recipients: z.array(FieldRecipientSchema),
  hubApprovals: z.array(z.object({ deviceId: uuidSchema, supervisorId: uuidSchema })).optional(),
  supervisors: z.array(z.object({ id: uuidSchema, name: z.string() })).optional(),
  hubStaff: z.array(z.object({ id: uuidSchema, name: z.string() })).optional(),
  hub: FieldHubSchema.optional(),
  hubState: z.enum(HUB_STATES).optional(),
  fieldPolicy: FieldPolicySchema.optional(),
});
export type PackageChunk = z.output<typeof PackageChunkSchema>;

// ---- changes, files, config

export const ChangesSchema = z.object({
  cursor: z.string(),
  revokedHashes: z.array(hex64Schema),
  removedRecipientIds: z.array(uuidSchema),
  /** Recipients whose collection was reversed: they are waiting again. Applied before collectedRecipientIds (a corrected collection may follow). */
  reversedRecipientIds: z.array(uuidSchema),
  /**
   * The newest reversal of each of those recipients (`id` is the recipient). The feed repeats a reversal it already listed, so a phone
   * tells a second reversal of the same family from the first one read again by `reversalId`. Optional: older servers do not send it.
   */
  reversals: z.array(z.object({ id: uuidSchema, reversalId: uuidSchema, at: dateTime })).optional(),
  /** `collectionId` lets a phone recognise its own handover when the server's answer was lost. */
  collectedRecipientIds: z.array(z.object({ id: uuidSchema, collectionId: uuidSchema, at: dateTime, stationName: z.string(), staffName: z.string() })),
  /** The hub to use now, or null: none is registered or usable, or this person is not on the staff list. */
  hub: FieldHubSchema.nullable(),
  /** `title`, `date` and `location` follow an edit made after the download (an emergency edit on the day). Older servers do not send them. */
  distribution: z.object({
    status: z.enum(DISTRIBUTION_STATUSES), lateUntil: IsoDateSchema.optional(), title: z.string().optional(), date: IsoDateSchema.optional(),
    location: z.object({ name: z.string(), address: z.string() }).optional(),
  }).optional(),
  wipe: z.enum(['distribution', 'all']).optional(),
  /** Why a `distribution` wipe: it is closed or cancelled (the phone may first send what it still holds), or its country is locked down (wipe at the next contact). */
  wipeReason: z.enum(['closed', 'lockdown']).optional(),
});
export type Changes = z.output<typeof ChangesSchema>;

export const FILE_CONTENT_TYPES = ['image/png', 'image/jpeg', 'application/json'] as const;
export const FilePresignSchema = z.object({
  collectionId: uuidSchema,
  kind: z.enum(COLLECTION_FILE_KINDS),
  sha256: hex64Schema,
  size: z.number().int().min(1).max(2_097_152),
  contentType: z.enum(FILE_CONTENT_TYPES),
});
export type FilePresignInput = z.output<typeof FilePresignSchema>;
export const FileCompleteSchema = z.object({ collectionId: uuidSchema, kind: z.enum(COLLECTION_FILE_KINDS) });
export type FileCompleteInput = z.output<typeof FileCompleteSchema>;

export const FieldConfigSchema = z.object({
  onlineTimeoutMs: z.number().int().min(1),
  minAppVersion: semver,
  packageMaxAgeHours: z.literal(24),
  changesIntervalSeconds: z.literal(60),
});
export type FieldConfig = z.output<typeof FieldConfigSchema>;
