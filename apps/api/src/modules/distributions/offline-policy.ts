import { sql, type Kysely, type RawBuilder } from 'kysely';
import type { ReviewReason } from '@bms/shared';
import type { DB } from '../../platform/db';
import { FieldError } from '../field/field.errors';

/**
 * A handover made on a phone and sent by the field sync (Phase 3c). The aid was already handed over, so a check the server
 * makes on the distribution date that the phone could not make is not a reason to lose the handover: it is saved and waits in
 * Needs review. Everything about that leniency is in this file; the 3b collection core only asks.
 */
export interface OfflineOptions {
  /** The staff member who made the handover: the owner of the phone, also when a Country Manager sends their queue. */
  staffUserId: string;
  supervisorId?: string;
  deviceId: string;
  batchId: string;
  /** The sync's own reasons for review: a revoked device, a deactivated staff member, a locked country, a card revoked after the last pull. */
  review: boolean;
  /** This person downloaded the list on that phone, which on held zakat only the staff of the distribution can do. */
  downloaded?: boolean;
  /** Runs in the transaction that saves the handover (not for a replay): what the sync itself must record with it. */
  recorded?: (tx: Kysely<DB>) => Promise<void>;
}

/** Whether a phone's clock was far from the server's when it sent `deviceTime`: over 72 hours behind or 10 minutes ahead. */
export const clockGap = (deviceTime: string): RawBuilder<boolean> =>
  sql<boolean>`(${deviceTime}::timestamptz < now() - interval '72 hours' or ${deviceTime}::timestamptz > now() + interval '10 minutes')`;

/** The reason a duplicate made offline carries (a collection that conflicts with an accepted one is saved with it). */
export const OFFLINE_CONFLICT_REASON = 'offline_conflict';

/**
 * The refusals an offline handover is saved for review instead of (completion plan, rule 20): the state and the dates of the distribution,
 * the staff, the receipt, and the eligibility of the person, as the server finds them. Each with the reason the reviewer reads.
 */
const REVIEWABLE = {
  not_started: 'not_started', collection_window_closed: 'collection_window_closed', recipient_marked: 'recipient_marked',
  not_eligible_for_fund: 'not_eligible', eligibility_differs: 'eligibility_differs',
  not_scheduled: 'not_scheduled', distribution_closed: 'distribution_closed', distribution_cancelled: 'distribution_cancelled',
  no_head_of_household: 'no_head', staff_not_assigned: 'staff_not_assigned',
} as const satisfies Record<string, ReviewReason>;
export type ReviewableRefusal = keyof typeof REVIEWABLE;

/** Held zakat is online only in 3c (call 2): no leniency of any kind applies to it, and a sync item for it is refused whatever its mode. */
export function assertOfflineAllowed(off: OfflineOptions | undefined, fundingSource: string): void {
  if (off && fundingSource === 'held_trust') {
    throw new FieldError('held_trust_online_only', 'This distribution pays from held zakat, which can only be recorded while the phone is online, so this handover was not saved. Connect to the internet and record it again.');
  }
}

/** A cash handover made on a phone needs its receipt (signature, thumbprint or paper); one that arrives without it is reviewed. */
export async function reviewReceipt(tx: Kysely<DB>, off: OfflineOptions | undefined, review: ReviewTrail, distributionId: string, receipt: string | undefined): Promise<void> {
  if (!off || receipt !== undefined) return;
  const cash = (await sql`select 1 from distribution_items where distribution_id = ${distributionId}::uuid and kind = 'cash'`.execute(tx)).rows.length > 0;
  if (cash) review.missingReceipt();
}

/**
 * Collects why a handover waits in Needs review. `instead(code, refusal)` is called where the 3b core would refuse: online it throws
 * the refusal as before; offline it records that the handover is saved for review and returns.
 */
export class ReviewTrail {
  private flagged: boolean;
  /** Why, for the reviewer. Empty for held zakat that passed every check: it waits for its decisions, not for a fault. */
  readonly reasons = new Set<ReviewReason>();

  constructor(private readonly off: OfflineOptions | undefined) {
    this.flagged = off?.review === true;
    if (this.flagged) this.reasons.add('origin_unconfirmed');
  }

  get needed(): boolean { return this.flagged; }

  missingApproval(): void {
    this.flagged = true;
    this.reasons.add('approval_missing');
  }

  missingReceipt(): void {
    this.flagged = true;
    this.reasons.add('receipt_missing');
  }

  holdJournal(): void { this.flagged = true; }

  instead(code: ReviewableRefusal, refusal: () => Error): void {
    if (this.off) {
      this.flagged = true;
      this.reasons.add(REVIEWABLE[code]);
      return;
    }
    throw refusal();
  }

  /** The phone's eligibility id is evidence only: a difference from the server's own is reviewed. */
  eligibility(phone: string | undefined, server: string | null): void {
    if (this.off && (phone ?? null) !== server) this.instead('eligibility_differs', () => new Error('unreachable'));
  }
}
