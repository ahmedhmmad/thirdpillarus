/**
 * The changes feed re-reads this much below its cursor. Row stamps (revoked_at, removed_at, received_at) are transaction-start
 * `now()`, so a transaction that started early can commit after a later one was already read; the cursor (newest stamp seen)
 * would then sit above it and the row would never be listed. Re-reading a window below the cursor catches it. The phone
 * dedups by id/hash, so a re-delivered item is harmless. A transaction longer than this is not covered (none is: web writes
 * here are single statements).
 */
export const FEED_OVERLAP_SECONDS = 120;

/**
 * Task 6 call 16 ("did the phone have a recent enough view of the changes feed?") must compare against this, never against
 * the raw `field_packages.last_pulled_at`: a row stamped just before that moment may have committed after the pull read.
 * A server-side stamp S is surely known to the phone only when `S < pulledBefore(lastPulledAt)`.
 */
export function pulledBefore(lastPulledAt: Date): Date {
  return new Date(lastPulledAt.getTime() - FEED_OVERLAP_SECONDS * 1000);
}
