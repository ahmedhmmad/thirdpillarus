import { sql, type Kysely } from 'kysely';
import { URGENCY_ORDER, evaluate, householdFacts, suggestionFactsKey, usesMedicalField, type Condition } from '@bms/shared';

export const SUGGESTION_BATCH = 200;

interface Family {
  id: string; country_id: string; family_type: string | null; governorate: string | null; housing: string | null; would_rent: boolean | null; member_count: number; head_id: string | null;
  tags: Record<string, string[]>; enrolments: Array<{ programId: string; status: string }>;
}

/**
 * Compares every approved family with the rules of its country's programs and records the outcome through app.record_program_matches
 * (0095), which opens a "Program suggestion" item for a NEW match only. A match needs every condition to hold. When a program's rules
 * read medical answers, the job reads whether anyone has a condition and the highest urgency (never the condition itself) through
 * app.worker_medical_facts; row security shows such a suggestion only to staff with medical access (0120). The answers are kept nowhere:
 * the remembered facts leave them out. The worker has no table access. One log line, counts only.
 */
export async function runProgramSuggestionsNightly(
  db: Kysely<any>, // eslint-disable-line @typescript-eslint/no-explicit-any
  log: (line: Record<string, unknown>) => void,
): Promise<{ families: number; opened: number; closed: number }> {
  const programs = (await sql<{ country_id: string; program_id: string; rules: Condition[] }>`select country_id, program_id, rules from app.suggestion_programs()`.execute(db)).rows;
  const medicalCountries = new Set(programs.filter((p) => usesMedicalField(p.rules)).map((p) => p.country_id));
  const counts = { families: 0, opened: 0, closed: 0 };
  let after: string | null = null;
  for (;;) {
    const batch: Family[] = (await sql<Family>`select * from app.suggestion_households(${after}::uuid, ${SUGGESTION_BATCH})`.execute(db)).rows;
    if (!batch.length) break;
    after = batch[batch.length - 1]!.id;
    counts.families += batch.length;
    const medical = await medicalAnswers(db, batch.filter((f) => medicalCountries.has(f.country_id)).map((f) => f.id));
    for (const f of batch) {
      const facts = householdFacts({ ...(medicalCountries.has(f.country_id) ? medical.get(f.id) ?? { anyCondition: false, highestUrgency: null } : {}), familyType: f.family_type, governorate: f.governorate, housing: f.housing, wouldRent: f.would_rent, memberCount: f.member_count, headId: f.head_id }, f.tags, f.enrolments);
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

interface MedicalAnswers { anyCondition: boolean; highestUrgency: string | null }
/** Per family with a medical answer of a living member. A family without one has no condition recorded. */
async function medicalAnswers(db: Kysely<any>, households: string[]): Promise<Map<string, MedicalAnswers>> { // eslint-disable-line @typescript-eslint/no-explicit-any
  const out = new Map<string, MedicalAnswers>();
  if (!households.length) return out;
  const rows = (await sql<{ household_id: string; has_condition: boolean; urgency: string | null }>`
    select p.household_id, m.has_condition, m.urgency
    from app.worker_medical_facts(${households}::uuid[], '{}'::text[]) m join app.retag_people(${households}::uuid[]) p on p.person_id = m.person_id
    where not p.deceased`.execute(db)).rows;
  const rank = (u: string | null) => URGENCY_ORDER.indexOf(u as never);
  for (const r of rows) {
    const cur = out.get(r.household_id) ?? { anyCondition: false, highestUrgency: null };
    out.set(r.household_id, { anyCondition: cur.anyCondition || r.has_condition, highestUrgency: rank(r.urgency) > rank(cur.highestUrgency) ? r.urgency : cur.highestUrgency });
  }
  return out;
}
