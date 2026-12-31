import { z } from 'zod';
import { CURRENCY_CODES } from '../currencies';
import { MoneySchema } from '../money';
import { reasonSchema, uuidSchema } from './common';
import { IsoDateSchema } from './families';
import type { AssistanceMethod, AssistanceType } from './money';

export const DISTRIBUTION_STATUSES = ['pending', 'scheduled', 'closed', 'cancelled'] as const;
export const FUND_RULES = ['zakat_and_sadaqah', 'zakat_only', 'sadaqah_only'] as const;
export const RECIPIENT_UNITS = ['household', 'person'] as const;
export const RECIPIENT_STATUSES = ['waiting', 'collected', 'denied', 'absent', 'removed'] as const;
export const RECIPIENT_VIA = ['listed', 'override'] as const;
export const AID_KINDS = ['cash', 'food_parcel', 'clothing_voucher', 'hygiene_kit', 'blankets', 'other_aid'] as const;
export const TOKEN_KINDS = ['family', 'distribution', 'digital'] as const;
export const HOLDER_ROLES = ['head', 'spouse', 'representative'] as const;
export const SCAN_RESULTS = [
  'on_list', 'on_list_other_station', 'not_on_list', 'already_collected', 'revoked', 'not_valid_for_distribution',
  'not_eligible_for_fund', 'unknown_token',
] as const;
/** What the reviewer of a double collection decides, and (separately) why it happened. */
export const DUPLICATE_OUTCOMES = ['keep_as_recorded', 'move_to_sadaqah', 'reverse'] as const;
export const DUPLICATE_REASONS = ['staff_error', 'fraud', 'other'] as const;
/** The ScanDistribution mockup's reason lists, as stable codes (the web shows the en or ar label). */
export const OVERRIDE_REASONS = ['missed_when_built', 'newly_displaced', 'emergency_need', 'supervisor_instruction', 'other'] as const;
/** (Named apart from the application review's DENY_REASONS.) */
export const DISTRIBUTION_DENY_REASONS = [
  'outside_area', 'not_enrolled', 'not_zakat_eligible', 'photo_mismatch', 'similar_aid_this_month', 'other',
] as const;
/** The Partners mockup's lists. */
export const PARTNER_TYPES = ['masjid', 'charity', 'foundation', 'company', 'community_group', 'other'] as const;
export const PARTNER_DOC_TYPES = ['mou', 'charity_status', 'tax_exemption', 'registration_certificate', 'other_legal'] as const;

export type DistributionStatus = (typeof DISTRIBUTION_STATUSES)[number];
export type FundRule = (typeof FUND_RULES)[number];
export type RecipientUnit = (typeof RECIPIENT_UNITS)[number];
export type RecipientStatus = (typeof RECIPIENT_STATUSES)[number];
export type RecipientVia = (typeof RECIPIENT_VIA)[number];
export type AidKind = (typeof AID_KINDS)[number];
export type TokenKind = (typeof TOKEN_KINDS)[number];
export type HolderRole = (typeof HOLDER_ROLES)[number];
export type ScanResultCode = (typeof SCAN_RESULTS)[number];
export type DuplicateOutcome = (typeof DUPLICATE_OUTCOMES)[number];
export type DuplicateReason = (typeof DUPLICATE_REASONS)[number];
export type OverrideReason = (typeof OVERRIDE_REASONS)[number];
export type DistributionDenyReason = (typeof DISTRIBUTION_DENY_REASONS)[number];
export type PartnerType = (typeof PARTNER_TYPES)[number];
export type PartnerDocType = (typeof PARTNER_DOC_TYPES)[number];

/** How each aid kind becomes a 3a assistance event (call 4). `typeOther` is the free-text type when type is `other`. */
export const AID_KIND_MAP: Record<AidKind, { type: AssistanceType; typeOther?: string; method: AssistanceMethod }> = {
  cash: { type: 'monthly_cash', method: 'cash' },
  food_parcel: { type: 'food_parcel', method: 'in_kind' },
  blankets: { type: 'winter_kit', method: 'in_kind' },
  clothing_voucher: { type: 'other', typeOther: 'clothing voucher', method: 'voucher' },
  hygiene_kit: { type: 'other', typeOther: 'hygiene kit', method: 'in_kind' },
  other_aid: { type: 'other', method: 'in_kind' },
};

const text = (max: number) => z.string().trim().min(1).max(max);
const optText = (max: number) => z.string().trim().min(1).max(max).optional();
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'time must be HH:MM');

/** Hosts a location's map link may use (call 21); returned in the `map_url_invalid` params. */
export const MAP_ALLOWED_HOSTS = ['google.com/maps', 'maps.google.*', 'maps.app.goo.gl', 'goo.gl/maps'] as const;

export function isAllowedMapUrl(raw: string): boolean {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return false;
  }
  if (u.protocol !== 'https:') return false;
  const host = u.hostname.toLowerCase();
  const inMaps = u.pathname === '/maps' || u.pathname.startsWith('/maps/');
  if ((host === 'google.com' || host === 'www.google.com') && inMaps) return true;
  if (/^maps\.google\.[a-z]{2,3}(\.[a-z]{2})?$/.test(host)) return true;
  if (host === 'maps.app.goo.gl') return true;
  return host === 'goo.gl' && inMaps;
}

export const MapUrlSchema = z.string().trim().max(2000).refine(isAllowedMapUrl, 'map_url_invalid: use an https link from Google Maps');

export const LocationSchema = z.object({
  name: text(200),
  address: text(500),
  directions: optText(1000),
  mapUrl: MapUrlSchema,
});
export type LocationInput = z.output<typeof LocationSchema>;
/** `directions: null` clears the field. */
export const LocationPatchSchema = LocationSchema.partial().extend({ active: z.boolean().optional(), directions: text(1000).nullable().optional() }).strict()
  .refine((o) => Object.keys(o).length > 0, 'nothing to change');
export type LocationPatchInput = z.output<typeof LocationPatchSchema>;

export const PartnerSchema = z.object({
  name: text(200),
  type: z.enum(PARTNER_TYPES),
  registrationId: optText(100),
  country: text(100),
  address: text(500),
  mediaUrl: z.string().trim().url().max(2000).optional(),
  contactName: text(200),
  contactEmail: z.string().trim().email().max(320),
  contactPhone: text(50),
});
export type PartnerInput = z.output<typeof PartnerSchema>;
/** `registrationId: null` and `mediaUrl: null` clear those optional fields. */
export const PartnerPatchSchema = PartnerSchema.partial().extend({ status: z.enum(['draft', 'active']).optional(), registrationId: text(100).nullable().optional(), mediaUrl: z.string().trim().url().max(2000).nullable().optional() }).strict()
  .refine((o) => Object.keys(o).length > 0, 'nothing to change');
export type PartnerPatchInput = z.output<typeof PartnerPatchSchema>;

export const PartnerDocumentSchema = z.object({
  docType: z.enum(PARTNER_DOC_TYPES),
  documentId: uuidSchema,
  signedOn: IsoDateSchema.optional(),
});
export type PartnerDocumentInput = z.output<typeof PartnerDocumentSchema>;

export const ProgramPartnersSchema = z.object({
  partnerIds: z.array(uuidSchema).max(200).refine((a) => new Set(a).size === a.length, 'partners must not repeat'),
});
export type ProgramPartnersInput = z.output<typeof ProgramPartnersSchema>;

const ItemSchema = z.object({
  kind: z.enum(AID_KINDS),
  money: MoneySchema,
  item: optText(200),
  quantity: z.number().int().min(1).max(100_000).optional(),
});
/** One aid line of a distribution (also used by the field app package). */
export const AidItemSchema = ItemSchema;

export const CreateDistributionSchema = z
  .object({
    programId: uuidSchema,
    title: text(200),
    status: z.enum(['pending', 'scheduled']),
    date: IsoDateSchema,
    startTime: time.optional(),
    endTime: time.optional(),
    lateUntil: IsoDateSchema.optional(),
    locationId: uuidSchema,
    fundRule: z.enum(FUND_RULES),
    fundingSource: z.enum(['pool', 'held_trust']),
    unit: z.enum(RECIPIENT_UNITS),
    currency: z.enum(CURRENCY_CODES),
    items: z.array(ItemSchema).min(1).max(6),
    disclaimerEn: text(2000),
    disclaimerAr: text(2000),
    staffIds: z.array(uuidSchema).max(200).optional(),
  })
  .superRefine((v, ctx) => {
    if (v.fundingSource === 'held_trust' && v.fundRule !== 'zakat_only') {
      ctx.addIssue({ code: 'custom', path: ['fundingSource'], message: 'held_trust needs the fund rule Zakat only' });
    }
    if (v.lateUntil !== undefined && v.lateUntil < v.date) {
      ctx.addIssue({ code: 'custom', path: ['lateUntil'], message: 'the late-collection date cannot be before the distribution date' });
    }
    const seen = new Set<string>();
    v.items.forEach((it, i) => {
      if (seen.has(it.kind)) ctx.addIssue({ code: 'custom', path: ['items', i, 'kind'], message: 'each aid kind can appear once' });
      seen.add(it.kind);
      if (it.kind === 'other_aid' && it.item === undefined) {
        ctx.addIssue({ code: 'custom', path: ['items', i, 'item'], message: 'other aid needs a description' });
      }
      if (it.money.currency !== v.currency) {
        ctx.addIssue({ code: 'custom', path: ['items', i, 'money', 'currency'], message: 'every item uses the distribution currency' });
      }
    });
  });
export type CreateDistributionInput = z.output<typeof CreateDistributionSchema>;

/** PATCH: any subset of the create fields. */
export const UpdateDistributionSchema = z
  .object({
    title: text(200), status: z.enum(['pending', 'scheduled', 'cancelled']), date: IsoDateSchema, startTime: time, endTime: time,
    lateUntil: IsoDateSchema, locationId: uuidSchema, disclaimerEn: text(2000), disclaimerAr: text(2000),
    items: z.array(ItemSchema).min(1).max(6), staffIds: z.array(uuidSchema).max(200),
  })
  .partial()
  .strict()
  .refine((o) => Object.keys(o).length > 0, 'nothing to change');
export type UpdateDistributionInput = z.output<typeof UpdateDistributionSchema>;

/**
 * A change to a distribution on its day (or in its late-collection days), when PATCH takes only the staff list. Needs `approve_overrides`
 * and a reason. `null` takes the late-collection date or a time away. `cancel` stands alone.
 */
export const EmergencyEditSchema = z
  .object({
    reason: z.string().trim().min(10).max(1000),
    title: text(200).optional(), date: IsoDateSchema.optional(), startTime: time.nullable().optional(), endTime: time.nullable().optional(),
    lateUntil: IsoDateSchema.nullable().optional(), locationId: uuidSchema.optional(), cancel: z.literal(true).optional(),
  })
  .strict()
  .superRefine((o, ctx) => {
    const changes = Object.entries(o).filter(([k, v]) => k !== 'reason' && v !== undefined).length;
    if (changes === 0) ctx.addIssue({ code: 'custom', message: 'nothing to change' });
    if (o.cancel && changes > 1) ctx.addIssue({ code: 'custom', path: ['cancel'], message: 'cancelling cannot be combined with another change' });
  });
export type EmergencyEditInput = z.output<typeof EmergencyEditSchema>;

const amountText = z.string().trim().regex(/^\d{1,15}(\.\d{1,3})?$/, 'expected a positive decimal amount');
/** `amounts`: the cash of single recipients, by the same id, in the distribution's currency. Left out: the distribution's own amount. */
export const AddRecipientsSchema = z.object({ ids: z.array(uuidSchema).min(1).max(200), amounts: z.record(uuidSchema, amountText).optional() })
  .refine((v) => Object.keys(v.amounts ?? {}).every((id) => v.ids.includes(id)), { message: 'an amount belongs to someone in ids', path: ['amounts'] });
export type AddRecipientsInput = z.output<typeof AddRecipientsSchema>;

/** PUT .../recipients/:rid/amount: the cash of one recipient; null goes back to the distribution's amount. */
export const RecipientAmountSchema = z.object({ amount: amountText.nullable() }).strict();
export type RecipientAmountInput = z.output<typeof RecipientAmountSchema>;

export const StationSchema = z.object({ name: text(100) });
export type StationInput = z.output<typeof StationSchema>;

export const FundingSchema = z.object({
  /** A partner pays up to an amount (`budget`) or up to a number of families (`families`): one of the two. */
  rows: z.array(z.object({
    partnerId: uuidSchema, budget: MoneySchema.optional(), families: z.number().int().min(1).max(1_000_000).optional(), fund: z.enum(['zakat', 'sadaqah']),
  }).refine((r) => (r.budget === undefined) !== (r.families === undefined), { message: 'give an amount or a number of families, not both', path: ['budget'] })).max(50),
});
export type FundingInput = z.output<typeof FundingSchema>;

export const IssueTokensSchema = z.object({ recipientIds: z.array(uuidSchema).min(1).max(200).optional() });
export type IssueTokensInput = z.output<typeof IssueTokensSchema>;

export const RECEIPT_KINDS = ['signature', 'thumbprint', 'paper'] as const;
export const COLLECTION_FILE_KINDS = ['signature', 'signature_strokes', 'thumbprint', 'family_photo', 'document'] as const;
export const MAX_COLLECTION_FILE_BYTES = 2_097_152;
export const hex64Schema = z.string().regex(/^[0-9a-f]{64}$/, 'a SHA-256 as 64 lowercase hex characters');

/** The fields of a collection; the schemas below add the offline rule. (An object, so the lenient and override variants can extend it.) */
export const CollectionInputObject = z.object({
  id: uuidSchema,
  recipientId: uuidSchema,
  stationId: uuidSchema.optional(),
  method: z.enum(['scan', 'manual']),
  mode: z.enum(['online', 'offline']),
  deviceTime: z.string().datetime({ offset: true }),
  collectedByPersonId: uuidSchema,
  identityChecked: z.literal(true, { errorMap: () => ({ message: 'identity_not_checked: confirm the person matches the record first' }) }),
  otherStationReason: optText(500),
  receipt: z.enum(RECEIPT_KINDS).optional(),
  files: z.array(z.object({ kind: z.enum(COLLECTION_FILE_KINDS), sha256: hex64Schema, size: z.number().int().min(1).max(MAX_COLLECTION_FILE_BYTES) })).max(5)
    .refine(files => new Set(files.map(f => f.kind)).size === files.length, 'a file kind may only be declared once').optional(),
  tokenHash: hex64Schema.optional(),
  eligibilityId: uuidSchema.optional(),
  deviceId: uuidSchema.optional(),
});
export const refineOfflineNeedsDevice = (v: { mode: string; deviceId?: string }, ctx: z.RefinementCtx): void => {
  if (v.mode === 'offline' && v.deviceId === undefined) {
    ctx.addIssue({ code: 'custom', path: ['deviceId'], message: 'an offline collection must say which phone recorded it (deviceId)' });
  }
};
export const CollectionInputSchema = CollectionInputObject.superRefine(refineOfflineNeedsDevice);
export type CollectionInput = z.output<typeof CollectionInputSchema>;

export const OverrideDuplicateObject = CollectionInputObject.extend({ reason: reasonSchema });
export const OverrideDuplicateSchema = OverrideDuplicateObject.superRefine(refineOfflineNeedsDevice);
export type OverrideDuplicateInput = z.output<typeof OverrideDuplicateSchema>;

export const MarkInputSchema = z
  .object({ recipientId: uuidSchema, status: z.enum(['denied', 'absent']), reason: z.enum(DISTRIBUTION_DENY_REASONS).optional(), note: optText(500) })
  .superRefine((v, ctx) => {
    if (v.status === 'denied' && v.reason === undefined) {
      ctx.addIssue({ code: 'custom', path: ['reason'], message: 'deny_reason_required: say why this person was denied' });
    }
  });
export type MarkInput = z.output<typeof MarkInputSchema>;

/** What "mark as received now" needs besides the recipient (who is made by the override itself). */
export const OverrideCollectionSchema = CollectionInputObject.omit({ recipientId: true, method: true, mode: true, receipt: true, files: true, tokenHash: true, eligibilityId: true, deviceId: true });
export const OverrideAddObject = z.object({
  householdId: uuidSchema,
  personId: uuidSchema.optional(),
  reason: z.enum(OVERRIDE_REASONS),
  note: optText(500),
  markReceived: z.boolean(),
  collection: OverrideCollectionSchema.optional(),
});
export const refineOverrideAdd = (v: { markReceived: boolean; collection?: unknown }, ctx: z.RefinementCtx): void => {
  if (v.markReceived && v.collection === undefined) {
    ctx.addIssue({ code: 'custom', path: ['collection'], message: 'to mark the family as received now, send the collection details (id, who collected, time)' });
  }
};
export const OverrideAddSchema = OverrideAddObject.superRefine(refineOverrideAdd);
export type OverrideAddInput = z.output<typeof OverrideAddSchema>;

// The second shape supports previously installed clients only.
const scanCard = <T extends z.ZodRawShape>(extra: T) => z.union([
  z.object({ tokenHash: z.string().regex(/^[0-9a-f]{64}$/), stationId: uuidSchema.optional(), ...extra }).strict(),
  z.object({ token: z.string().min(1).max(2000), stationId: uuidSchema.optional(), ...extra }).strict(),
]);
export const ScanRequestSchema = scanCard({});
export type ScanRequestInput = z.output<typeof ScanRequestSchema>;

/** Denying aid to a scanned person who is not on the list: stored in the scan log with the reason (the token is hashed, never kept). */
export const ScanDenialSchema = scanCard({ reason: z.enum(DISTRIBUTION_DENY_REASONS), note: optText(500) });
export type ScanDenialInput = z.output<typeof ScanDenialSchema>;

export const SignedSheetSchema = z.object({ documentId: uuidSchema });
export type SignedSheetInput = z.output<typeof SignedSheetSchema>;

/** `closeWithMissingFiles` (a Country Manager, with a `reason`) closes although files taken at a handover (signature, thumbprint, photo, document) have not reached the server. */
export const CloseSchema = z.object({ reason: optText(1000), closeWithMissingFiles: z.boolean().optional() });
export type CloseInput = z.output<typeof CloseSchema>;

/** `lateUntil` is a new last collection date; it is required when the old window has already passed. */
export const ReopenSchema = z.object({ reason: z.string().trim().min(10).max(1000), lateUntil: IsoDateSchema.optional() });
export type ReopenInput = z.output<typeof ReopenSchema>;

/** The reason is required to move to sadaqah or reverse; "other" needs a note. */
export const DuplicateDecisionSchema = z
  .object({
    outcome: z.enum(DUPLICATE_OUTCOMES),
    reason: z.enum(DUPLICATE_REASONS).optional(),
    note: z.string().trim().min(5).max(1000).optional(),
  })
  .superRefine((v, ctx) => {
    if (v.outcome !== 'keep_as_recorded' && v.reason === undefined) {
      ctx.addIssue({ code: 'custom', path: ['reason'], message: 'say why: staff error, fraud or other' });
    }
    if (v.reason === 'other' && v.note === undefined) {
      ctx.addIssue({ code: 'custom', path: ['note'], message: 'a note is required when the reason is other' });
    }
  });
export type DuplicateDecisionInput = z.output<typeof DuplicateDecisionSchema>;
