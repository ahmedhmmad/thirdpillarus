import { sql, type Kysely } from 'kysely';
import { findHomePairs, type HomeCandidate, type HomeSharesWith } from '@bms/shared';

export const HOME_MATCH_NIGHTLY_QUEUE = 'homes.match-nightly';

interface Row { id: string; country_id: string; governorate: string | null; area: string | null; details: string | null; shares_with: string | null }

const sharesWith = (v: string | null): HomeSharesWith | null => (v === 'none' || v === 'related' || v === 'unrelated' ? v : null);

/**
 * Compares the addresses of every household that may share a home (per country) and records each matching pair in home_match_reviews
 * through app.home_match_record, which skips linked pairs, keeps decisions, and reopens a dismissed pair only when an address changed.
 * The worker has no table access: it reads through app.home_match_households (address and housing.sharesWith only, never medical data).
 * One log line, counts only.
 */
export async function runHomeMatchNightly(
  db: Kysely<any>, // eslint-disable-line @typescript-eslint/no-explicit-any
  log: (line: Record<string, unknown>) => void,
): Promise<{ pairs: number; inserted: number; reopened: number }> {
  const rows = (await sql<Row>`select * from app.home_match_households(null)`.execute(db)).rows;
  const byCountry = new Map<string, HomeCandidate[]>();
  for (const r of rows) {
    const list = byCountry.get(r.country_id) ?? [];
    list.push({ id: r.id, governorate: r.governorate, area: r.area, details: r.details, sharesWith: sharesWith(r.shares_with) });
    byCountry.set(r.country_id, list);
  }
  const counts = { pairs: 0, inserted: 0, reopened: 0 };
  for (const list of byCountry.values()) {
    for (const p of findHomePairs(list)) {
      counts.pairs += 1;
      const r = (await sql<{ r: string }>`select app.home_match_record(${p.a}::uuid, ${p.b}::uuid, ${p.strength}, ${JSON.stringify(p.reasons)}::jsonb) as r`.execute(db)).rows[0]!.r;
      if (r === 'inserted') counts.inserted += 1;
      if (r === 'reopened') counts.reopened += 1;
    }
  }
  log({ event: 'homes.match_nightly', households: rows.length, ...counts });
  return counts;
}
