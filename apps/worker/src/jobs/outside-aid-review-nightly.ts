import { sql, type Kysely } from 'kysely';

/**
 * Opens the "Outside aid review" items that are due within 30 days (12 months after the last review, or after approval), one open
 * item per family, through app.open_outside_aid_reviews (0094): the worker has no table access. One log line, a count only.
 */
export async function runOutsideAidReviewNightly(
  db: Kysely<any>, // eslint-disable-line @typescript-eslint/no-explicit-any
  log: (line: Record<string, unknown>) => void,
  now: Date = new Date(),
): Promise<{ opened: number }> {
  const opened = (await sql<{ n: number }>`select app.open_outside_aid_reviews(${now}::timestamptz) as n`.execute(db)).rows[0]!.n;
  log({ event: 'outside_aid.review_nightly', opened });
  return { opened };
}
