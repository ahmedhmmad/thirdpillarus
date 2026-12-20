import { sql, type Kysely } from 'kysely';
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
}

/** The reason a duplicate made offline carries (a collection that conflicts with an accepted one is saved with it). */
export const OFFLINE_CONFLICT_REASON = 'offline_conflict';

/** The refusals an offline handover is saved for review instead of: the date and the eligibility of the person, as the server finds them. */
export type ReviewableRefusal = 'not_started' | 'collection_window_closed' | 'recipient_marked' | 'not_eligible_for_fund' | 'eligibility_differs';
const REVIEWABLE: ReadonlySet<ReviewableRefusal> = new Set(['not_started', 'collection_window_closed', 'recipient_marked', 'not_eligible_for_fund', 'eligibility_differs']);

/** Held zakat is online only in 3c (call 2): no leniency of any kind applies to it, and a sync item for it is refused whatever its mode. */
export function assertOfflineAllowed(off: OfflineOptions | undefined, fundingSource: string): void {
  if (off && fundingSource === 'held_trust') {
    throw new FieldError('held_trust_online_only', 'This distribution pays from held zakat, which can only be recorded while the phone is online, so this handover was not saved. Connect to the internet and record it again.');
  }
}

/** A cash handover made on a phone needs its receipt (signature, thumbprint or paper). */
export async function assertReceipt(tx: Kysely<DB>, off: OfflineOptions | undefined, distributionId: string, receipt: string | undefined): Promise<void> {
  if (!off || receipt !== undefined) return;
  const cash = (await sql`select 1 from distribution_items where distribution_id = ${distributionId}::uuid and kind = 'cash'`.execute(tx)).rows.length > 0;
  if (cash) throw new FieldError('receipt_required', 'A cash handover needs a receipt: a signature, a thumbprint or the paper sheet. Choose how the family confirmed receipt, then send it again.');
}

/**
 * Collects why a handover waits in Needs review. `instead(code, refusal)` is called where the 3b core would refuse: online it throws
 * the refusal as before; offline, for the codes above, it records that the handover is saved for review and returns.
 */
export class ReviewTrail {
  private flagged: boolean;

  constructor(private readonly off: OfflineOptions | undefined) {
    this.flagged = off?.review === true;
  }

  get needed(): boolean { return this.flagged; }

  missingApproval(): void { this.flagged = true; }

  holdJournal(): void { this.flagged = true; }

  instead(code: ReviewableRefusal, refusal: () => Error): void {
    if (this.off && REVIEWABLE.has(code)) {
      this.flagged = true;
      return;
    }
    throw refusal();
  }

  /** The phone's eligibility id is evidence only: a difference from the server's own is reviewed. */
  eligibility(phone: string | undefined, server: string | null): void {
    if (this.off && (phone ?? null) !== server) this.instead('eligibility_differs', () => new Error('unreachable'));
  }
}
