import { z } from 'zod';
import { CURRENCY_CODES } from '../currencies';
import { Money, MoneySchema } from '../money';
import { reasonSchema, uuidSchema } from './common';
import { IsoDateSchema, WAKALAH_SCOPES } from './families';

export const ASSISTANCE_TYPES = [
  'monthly_cash', 'food_parcel', 'rent', 'sponsorship_stipend', 'medical', 'education', 'winter_kit', 'other',
] as const;
export const ASSISTANCE_METHODS = ['mobile_wallet', 'cash', 'bank_transfer', 'voucher', 'in_kind'] as const;
export const FUNDS = ['zakat', 'sadaqah'] as const;
export const FUNDING_SOURCES = ['pool', 'held_trust'] as const;
export const EVENT_FLAGS = ['pending_rate', 'needs_review', 'duplicate'] as const;
export const JOURNAL_KINDS = ['receipt', 'spend', 'payout', 'conversion', 'reversal', 'opening_balance'] as const;
export const REVERSAL_TARGETS = ['event', 'journal'] as const;

export type AssistanceType = (typeof ASSISTANCE_TYPES)[number];
export type AssistanceMethod = (typeof ASSISTANCE_METHODS)[number];
export type Fund = (typeof FUNDS)[number];
export type FundingSource = (typeof FUNDING_SOURCES)[number];
export type EventFlag = (typeof EVENT_FLAGS)[number];
export type JournalKind = (typeof JOURNAL_KINDS)[number];
export type ReversalTarget = (typeof REVERSAL_TARGETS)[number];

const text = (max: number) => z.string().trim().min(1).max(max);

/** The largest amount (in minor units) one money request may carry: far below bigint, safe for every report sum. */
export const MAX_AMOUNT_MINOR = 10_000_000_000_000n;
/** The largest in-kind quantity one event may carry. */
export const MAX_QUANTITY = 100_000;

/** A MoneySchema whose amount is also greater than zero and at most MAX_AMOUNT_MINOR minor units. */
const PositiveMoneySchema = MoneySchema.superRefine((v, ctx) => {
  try {
    const m = Money.parse(v.amount, v.currency);
    if (!m.isPositive()) ctx.addIssue({ code: 'custom', path: ['amount'], message: 'amount must be greater than zero' });
    else if (m.minor > MAX_AMOUNT_MINOR) ctx.addIssue({ code: 'custom', path: ['amount'], message: 'amount_too_large: the amount is larger than the system accepts in one entry (10 trillion minor units); check the digits and the currency' });
  } catch {
    // MoneySchema already reported the malformed amount.
  }
});

export const LogAssistanceSchema = z
  .object({
    /** The person the aid is for: every zakat check uses this person. */
    personId: uuidSchema,
    /** The household member who received it. */
    collectedByPersonId: uuidSchema,
    programId: uuidSchema,
    type: z.enum(ASSISTANCE_TYPES),
    typeOther: text(200).optional(),
    method: z.enum(ASSISTANCE_METHODS),
    item: text(200).optional(),
    quantity: z.number().int().min(1).max(MAX_QUANTITY, 'quantity_too_large: the quantity is larger than the system accepts (100000); check the number').optional(),
    money: PositiveMoneySchema,
    fund: z.enum(FUNDS),
    fundingSource: z.enum(FUNDING_SOURCES),
    eventDate: IsoDateSchema,
    reference: text(100).optional(),
    notes: z.string().trim().min(1).max(2000).optional(),
    proofDocumentId: uuidSchema.optional(),
    duplicateReason: reasonSchema.optional(),
  })
  .superRefine((v, ctx) => {
    if (v.type === 'other' && !v.typeOther) ctx.addIssue({ code: 'custom', path: ['typeOther'], message: 'typeOther is required when type is other' });
    if (v.method === 'in_kind') {
      if (!v.item) ctx.addIssue({ code: 'custom', path: ['item'], message: 'item is required for in-kind aid' });
      if (v.quantity === undefined) ctx.addIssue({ code: 'custom', path: ['quantity'], message: 'quantity is required for in-kind aid' });
    }
    if (v.fundingSource === 'held_trust' && v.fund !== 'zakat') ctx.addIssue({ code: 'custom', path: ['fundingSource'], message: 'held_trust requires fund zakat' });
  });
export type LogAssistanceInput = z.output<typeof LogAssistanceSchema>;

/** GET /api/assistance-events/check: the save checks without saving. eventDate defaults to today in the country. */
export const AssistanceCheckQuerySchema = z.object({
  personId: uuidSchema,
  programId: uuidSchema,
  type: z.enum(ASSISTANCE_TYPES),
  method: z.enum(ASSISTANCE_METHODS).optional(),
  fund: z.enum(FUNDS).optional(),
  fundingSource: z.enum(FUNDING_SOURCES).optional(),
  eventDate: IsoDateSchema.optional(),
  currency: z.enum(CURRENCY_CODES).optional(),
});
export type AssistanceCheckQuery = z.output<typeof AssistanceCheckQuerySchema>;

export const ReceiptSchema = z.object({
  personId: uuidSchema,
  money: PositiveMoneySchema,
  /** A donor reference code such as D-2214; never a name or other personal detail. */
  donorRef: z.string().regex(/^[A-Z]{1,4}-\d{1,8}$/, 'expected a donor code such as D-2214'),
  receivedOn: IsoDateSchema,
  scope: z.enum(WAKALAH_SCOPES),
  note: z.string().trim().min(1).max(1000).optional(),
});
export type ReceiptInput = z.output<typeof ReceiptSchema>;

export const OpeningBalanceSchema = z.object({
  personId: uuidSchema,
  money: PositiveMoneySchema,
  sourceRef: z.string().trim().min(1).max(100),
  asOf: IsoDateSchema,
});
export type OpeningBalanceInput = z.output<typeof OpeningBalanceSchema>;

export const ConversionSchema = z.object({
  personId: uuidSchema,
  from: PositiveMoneySchema,
  toCurrency: z.enum(CURRENCY_CODES),
  reason: reasonSchema,
});
export type ConversionInput = z.output<typeof ConversionSchema>;

/** How a payout leaves: every assistance method except in_kind (a payout hands over the money itself). */
export const PAYOUT_METHODS = ['mobile_wallet', 'cash', 'bank_transfer', 'voucher'] as const satisfies ReadonlyArray<AssistanceMethod>;
export type PayoutMethod = (typeof PAYOUT_METHODS)[number];

/** POST /api/ledger/revoke-payout: revoke a wakalah and, when it was the person's last active one, pay out every held balance. */
export const RevokePayoutSchema = z.object({
  wakalahId: uuidSchema,
  reason: reasonSchema,
  method: z.enum(PAYOUT_METHODS),
  reference: text(100).optional(),
});
export type RevokePayoutInput = z.output<typeof RevokePayoutSchema>;

/** POST /api/ledger/payout-due: pay out the person's whole payout_due balance in one currency (plan call 11). */
export const PayoutDueSchema = z.object({
  personId: uuidSchema,
  currency: z.enum(CURRENCY_CODES),
  method: z.enum(PAYOUT_METHODS),
  reference: text(100).optional(),
  reason: reasonSchema,
});
export type PayoutDueInput = z.output<typeof PayoutDueSchema>;

export const ReversalRequestSchema = z.object({
  target: z.enum(REVERSAL_TARGETS),
  targetId: uuidSchema,
  reason: z.string().trim().min(10).max(1000),
});
export type ReversalRequestInput = z.output<typeof ReversalRequestSchema>;

export const ReversalDecisionSchema = z
  .object({
    decision: z.enum(['approve', 'reject']),
    comment: z.string().trim().min(1).max(1000).optional(),
  })
  .superRefine((v, ctx) => {
    if (v.decision === 'reject' && !v.comment) ctx.addIssue({ code: 'custom', path: ['comment'], message: 'a comment is required when rejecting' });
  });
export type ReversalDecisionInput = z.output<typeof ReversalDecisionSchema>;

export const ResolveFlagSchema = z.object({
  flag: z.enum(EVENT_FLAGS),
  reason: z.string().trim().min(5).max(1000),
});
export type ResolveFlagInput = z.output<typeof ResolveFlagSchema>;

/** POST /api/assistance-events/:id/held-review: held zakat handed over offline, waiting for its decision. */
export const HELD_DECISIONS = ['approve', 'post', 'reject', 'move_to_sadaqah'] as const;
export type HeldDecision = (typeof HELD_DECISIONS)[number];
export const HeldReviewSchema = z.object({
  decision: z.enum(HELD_DECISIONS),
  reason: z.string().trim().min(5).max(1000),
}).strict();
export type HeldReviewInput = z.output<typeof HeldReviewSchema>;

/**
 * Why aid given offline waits in Needs review: the check that failed when the server received it. The texts are
 * `review.money.reason.<code>`.
 */
export const REVIEW_REASONS = [
  // checks of the aid itself
  'future_date', 'person_household', 'person_deceased', 'program_country', 'not_enrolled', 'not_eligible', 'no_wakalah', 'wakalah_scope',
  'proof_document', 'clock_gap',
  // checks of a handover at a distribution
  'not_started', 'collection_window_closed', 'recipient_marked', 'eligibility_differs', 'approval_missing',
  'not_scheduled', 'distribution_closed', 'distribution_cancelled', 'receipt_missing', 'no_head', 'staff_not_assigned',
  // who sent it
  'device_revoked', 'staff_deactivated', 'country_locked', 'origin_unconfirmed',
] as const;
export type ReviewReason = (typeof REVIEW_REASONS)[number];
