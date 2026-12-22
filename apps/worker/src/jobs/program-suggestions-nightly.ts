import { sql, type Kysely } from 'kysely';
import { evaluate, householdFacts, suggestionFactsKey, usesMedicalField, type Condition } from '@bms/shared';

export const SUGGESTION_BATCH = 200;

interface Family {
  id: string; country_id: string; family_type: string | null; governorate: string | null; housing: string | null; member_count: number; head_id: string | null;
  tags: Record<string, string[]>; enrolments: Array<{ programId: string; status: string }>;
}

/**
 * Compares every approved family with the rules of its country's programs and records the outcome through app.record_program_matches
 * (0095), which opens a "Program suggestion" item for a NEW match only. A match needs every condition to hold. A program whose rules
 * read medical answers is skipped: the job never asks for them, so a suggestion can never tell anyone about them; Program fit still
 * shows those programs. The worker has no table access. One log line, counts only.
 */
export async function runProgramSuggestionsNightly(
  db: Kysely<any>, // eslint-disable-line @typescript-eslint/no-explicit-any
  log: (line: Record<string, unknown>) => void,
): Promise<{ families: number; opened: number; closed: number }> {
  const programs = (await sql<{ country_id: string; program_id: string; rules: Condition[] }>`select country_id, program_id, rules from app.suggestion_programs()`.execute(db)).rows
    .filter((p) => !usesMedicalField(p.rules));
  const counts = { families: 0, opened: 0, closed: 0 };
  let after: string | null = null;
  for (;;) {
    const batch: Family[] = (await sql<Family>`select * from app.suggestion_households(${after}::uuid, ${SUGGESTION_BATCH})`.execute(db)).rows;
    if (!batch.length) break;
    after = batch[batch.length - 1]!.id;
    counts.families += batch.length;
    for (const f of batch) {
      const facts = householdFacts({ familyType: f.family_type, governorate: f.governorate, housing: f.housing, memberCount: f.member_count, headId: f.head_id }, f.tags, f.enrolments);
      const matched: string[] = [];
      const failed: string[] = [];
      for (const p of programs) {
        if (p.country_id !== f.country_id) continue;
        const r = evaluate(p.rules, facts);
        if (r.ok) matched.push(p.program_id);
        else if (r.results.some((x) => x.met === false)) failed.push(p.program_id);
      }
      const n = (await sql<{ opened: number; closed: number }>`
        select opened, closed from app.record_program_matches(${f.id}::uuid, ${matched}::uuid[], ${failed}::uuid[], ${suggestionFactsKey(facts)})`.execute(db)).rows[0]!;
      counts.opened += n.opened;
      counts.closed += n.closed;
    }
    if (batch.length < SUGGESTION_BATCH) break;
  }
  log({ event: 'programs.suggestions_nightly', ...counts });
  return counts;
}
