import { z } from 'zod';

/** Why a family's personal data is deleted by hand. A third reason, `rejected`, belongs to the nightly job. */
export const ERASURE_REASONS = ['request', 'left'] as const;
export type ErasureReason = (typeof ERASURE_REASONS)[number];

/** What must be settled first: the codes of app.erasure_blockers (migration 0117). */
export const ERASURE_BLOCKERS = ['held_balance', 'held_journal', 'open_reversal', 'event_review', 'open_distribution', 'recent_distribution'] as const;
export type ErasureBlockerCode = (typeof ERASURE_BLOCKERS)[number];
/** `clearsOn` is a date, given only where time alone settles it. */
export interface ErasureBlocker { code: ErasureBlockerCode; clearsOn: string | null }

/** `refCode` is the family's reference code, typed by hand. Only a family that never got one leaves it out. */
export const RequestErasureSchema = z.object({ reason: z.enum(ERASURE_REASONS), refCode: z.string().trim().max(40).optional() }).strict();
export type RequestErasureInput = z.output<typeof RequestErasureSchema>;

export type ErasureStatus = 'waiting' | 'finishing' | 'done';

/** On the family page: the deletion that waits or was done. A cancelled one is not shown. */
export interface HouseholdErasure {
  id: string;
  status: ErasureStatus;
  requestedAt: string;
  /** null when the system deleted an old rejected application */
  requestedBy: { nameEn: string | null; nameAr: string | null } | null;
  /** The deletion runs in the first night after this moment. */
  runAfter: string;
  /** While it waits: what would stop it today. */
  blockers: ErasureBlocker[];
  erasedAt: string | null;
}
